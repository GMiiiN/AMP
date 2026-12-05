import asyncio
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
from fastapi.testclient import TestClient

from app.deps import get_ai_service
from app.main import app
from app.repositories.vector_store import SqliteVectorStore, build_store
from app.services.gemini import GeminiService
from helpers import LAWYER, REQUEST, FakeAI, FakeEmbedder, record


class ScoredEmbedder(FakeEmbedder):
    """문서마다 질의 벡터 [1,0,0,0]과의 코사인 점수가 주어진 값이 되도록 단위 벡터를 만든다."""

    def __init__(self, scores):
        self.scores = scores

    def embed_documents(self, texts):
        vectors = []
        for text in texts:
            score = next(v for k, v in self.scores.items() if k in text)
            vectors.append(np.array([score, (1 - score ** 2) ** 0.5, 0, 0], dtype=np.float32))
        return vectors


class ApiTestCase(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.env = patch.dict(os.environ, {'CONSULTATION_MODE': 'demo', 'GEMINI_API_KEY': ''})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.addCleanup(app.dependency_overrides.clear)

    def use_ai(self, ai):
        app.dependency_overrides[get_ai_service] = lambda: ai
        return ai

    def make_index(self, records, embedder=None):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / 'index.sqlite3'
        build_store(records, path, embedder)
        return path


class DemoAndValidationTests(ApiTestCase):
    def test_demo_and_questions(self):
        self.assertEqual(self.client.get('/health').status_code, 200)
        self.assertEqual(len(self.client.get('/api/categories').json()['categories']), 10)
        questions = self.client.post('/api/consultations/questions', json=REQUEST).json()
        self.assertEqual(len(questions['questions']), 3)
        self.assertEqual(questions['mode'], 'template')
        data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['summary'], REQUEST['description'])
        self.assertTrue(1 <= len(data['precedents']) <= 3)
        self.assertEqual(data['mode'], 'demo')

    def test_demo_without_match_says_no_precedent(self):
        data = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '상속', 'description': '노트북 배터리 교체'}).json()
        self.assertEqual(data['precedents'], [])
        self.assertTrue(data['notice'].startswith('판례 근거 없음'))

    def test_validation_does_not_echo_input(self):
        secret = 'PRIVATE-EXAMPLE'
        response = self.client.post('/api/consultations/result', json={**REQUEST, 'category': secret})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(secret, response.text)
        self.assertEqual(response.json()['error']['code'], 'VALIDATION_ERROR')
        self.assertEqual(self.client.post('/api/consultations/result', json={**REQUEST, 'date': '2999-01-01'}).status_code, 422)

    def test_unknown_route_uses_common_error_format(self):
        response = self.client.get('/api/nope')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()['error']['code'], 'NOT_FOUND')

    def test_missing_index_and_other(self):
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            response = self.client.post('/api/consultations/result', json=REQUEST)
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()['error']['code'], 'INDEX_UNAVAILABLE')
            response = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['precedents'], [])


class RetrievalTests(ApiTestCase):
    def test_tfidf_category_filter_and_retrieval_response(self):
        path = self.make_index([record(), record('fixture-2', '교통사고')])
        store = SqliteVectorStore(path)
        self.assertEqual([r['id'] for r in store.search('임금체불', '임금 급여 지급 지연').records], ['fixture-1'])
        self.assertEqual(store.search('상속', '임금 급여 지급').records, [])
        self.assertEqual(store.search('기타', '임금 급여 지급').records, [])
        self.assertIsNone(store.embedding_info())
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            response = self.client.post('/api/consultations/result', json=REQUEST)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['mode'], 'retrieval')
            self.assertEqual(response.json()['searchMethod'], 'tfidf')
            self.assertEqual(response.json()['precedents'][0]['id'], 'fixture-1')

    def test_embedding_search_finds_meaning_and_respects_threshold(self):
        # 같은 카테고리에 주제가 다른 판례 두 건. 임베딩 검색은 의미가 가까운 것만 기준값을 넘는다.
        path = self.make_index([record('wage'), record('other', summary='부동산 매매 계약 해제')], FakeEmbedder())
        store = SqliteVectorStore(path, embedding_min_score=0.6)
        self.assertEqual(store.embedding_info().dimensions, 4)
        found = store.search('임금체불', '아무 문자열', FakeEmbedder().embed_documents(['임금'])[0])
        self.assertEqual(found.method, 'embedding')
        self.assertEqual([r['id'] for r in found.records], ['wage'])

    def test_rag_flow_returns_top_three_in_similarity_order(self):
        # 질의 벡터(임금 → 축 0)와의 코사인 점수가 서로 다른 후보를 점수 오름차순으로 넣는다.
        # 0.50 은 기준점(0.60) 미달, 0.95·0.85·0.75·0.65 중 상위 3건만 내림차순으로 나와야 한다.
        scores = {'s50': 0.50, 's65': 0.65, 's75': 0.75, 's85': 0.85, 's95': 0.95}
        records = [record(id, summary=f'임금 테스트 {id}') for id in scores]
        path = self.make_index(records, ScoredEmbedder(scores))
        ai = self.use_ai(FakeAI(cite=['s85']))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['mode'], 'rag')
        self.assertEqual(data['searchMethod'], 'embedding')
        self.assertEqual(data['summary'], 'AI 요약')
        self.assertEqual([p['id'] for p in data['precedents']], ['s95', 's85', 's75'])
        self.assertEqual([p['id'] for p in ai.calls[-1][2]], ['s95', 's85', 's75'])
        # AI가 인용한 판례에만 cited 가 표시된다.
        self.assertEqual([p['cited'] for p in data['precedents']], [False, True, False])
        self.assertIn('자문이 아닙니다', data['notice'])
        self.assertEqual([c[0] for c in ai.calls], ['embed', 'answer'])

    def test_rag_answer_carries_lawyer_guide(self):
        path = self.make_index([record()])
        self.use_ai(FakeAI(lawyer=LAWYER))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['mode'], 'rag')
        self.assertEqual(data['lawyer'], LAWYER)

    def test_invalid_lawyer_values_dropped_but_answer_kept(self):
        path = self.make_index([record()])
        bad = {'field': 'C9999', 'reason': '목록에 없는 분야예요.', 'questions': ['홍길동 변호사에게 맡기면 되나요?', '합의는 언제 하나요?', 3],
               'documents': ['김앤장 법률사무소 연락처', '010-1234-5678 로 연락', '근로계약서']}
        self.use_ai(FakeAI(lawyer=bad))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['summary'], 'AI 요약')
        # 응답은 null 값을 싣지 않는다. 틀린 분야와 그 이유는 빠지고 나머지 항목만 남는다.
        self.assertEqual(data['lawyer'], {'questions': ['합의는 언제 하나요?'], 'documents': ['근로계약서']})

    def test_answer_failure_has_no_lawyer_guide(self):
        # AI 가 실패하면 lawyer 는 비우고, 앱이 상담 분야의 기본 분야와 기관만 보여 준다.
        path = self.make_index([record()])
        self.use_ai(FakeAI(fail_generate=True, lawyer=LAWYER))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['mode'], 'retrieval')
        self.assertNotIn('lawyer', data)

    def test_other_category_general_answer_carries_lawyer_guide(self):
        self.use_ai(FakeAI(fail_search=True, lawyer=LAWYER))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            data = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'}).json()
        self.assertEqual(data['summary'], '일반 안내')
        self.assertEqual(data['lawyer']['field'], 'C07')

    def test_embedding_failure_falls_back_to_tfidf(self):
        path = self.make_index([record()], FakeEmbedder())
        self.use_ai(FakeAI(fail_embed=True))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['searchMethod'], 'tfidf')
        self.assertEqual(data['mode'], 'rag')

    def test_answer_failure_keeps_retrieved_precedents(self):
        path = self.make_index([record()])
        self.use_ai(FakeAI(fail_generate=True))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            response = self.client.post('/api/consultations/result', json=REQUEST)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data['mode'], 'retrieval')
        self.assertEqual(data['summary'], REQUEST['description'])
        self.assertEqual(data['searchMethod'], 'tfidf')
        self.assertEqual([p['id'] for p in data['precedents']], ['fixture-1'])
        self.assertEqual(data['precedents'][0]['sourceUrl'], record()['sourceUrl'])
        self.assertFalse(data['precedents'][0]['cited'])
        self.assertIn('AI 분석은 포함되지 않습니다', data['notice'])

    def test_answer_failure_keeps_top_three_and_sources(self):
        scores = {'s50': 0.50, 's65': 0.65, 's75': 0.75, 's85': 0.85, 's95': 0.95}
        records = [record(id, summary=f'임금 테스트 {id}') for id in scores]
        path = self.make_index(records, ScoredEmbedder(scores))
        self.use_ai(FakeAI(fail_generate=True))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            response = self.client.post('/api/consultations/result', json=REQUEST)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data['mode'], 'retrieval')
        self.assertEqual(data['searchMethod'], 'embedding')
        self.assertEqual([p['id'] for p in data['precedents']], ['s95', 's85', 's75'])
        self.assertTrue(all(p['sourceUrl'] == record()['sourceUrl'] for p in data['precedents']))
        self.assertTrue(all(not p['cited'] for p in data['precedents']))

    def test_no_match_does_not_call_generation(self):
        path = self.make_index([record(category='교통사고')])
        ai = self.use_ai(FakeAI())
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            data = self.client.post('/api/consultations/result', json=REQUEST).json()
        self.assertEqual(data['precedents'], [])
        self.assertTrue(data['notice'].startswith('판례 근거 없음'))
        self.assertNotIn('answer', [c[0] for c in ai.calls])

    def test_other_category_web_search_answer_with_sources(self):
        ai = self.use_ai(FakeAI())
        request = {**REQUEST, 'category': '기타', 'description': '연락처 010-1234-5678 로 계속 독촉 문자가 옵니다'}
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            data = self.client.post('/api/consultations/result', json=request).json()
        self.assertEqual(data['summary'], '웹 검색 안내')
        self.assertEqual(data['sources'], [{'title': 'example.go.kr', 'url': 'https://example.go.kr/guide'}])
        self.assertEqual(data['searchSuggestionsHtml'], '<div class="chips">검색 제안</div>')
        self.assertEqual(data['precedents'], [])
        self.assertTrue(data['notice'].startswith('판례 근거 없음'))
        self.assertEqual([c[0] for c in ai.calls], ['search'])
        # 웹 검색 모델에도 개인정보를 가린 상황만 보낸다.
        self.assertNotIn('010-1234-5678', json.dumps(ai.calls[0][1], ensure_ascii=False))

    def test_other_category_both_answers_fail_returns_retry_error(self):
        self.use_ai(FakeAI(fail_search=True, fail_generate=True))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            response = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'})
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()['error']['code'], 'AI_UNAVAILABLE')

    def test_other_category_general_answer_over_budget_returns_retry_error(self):
        class SlowGeneral(FakeAI):
            async def generate_general_answer(self, situation):
                await asyncio.sleep(1)
        self.use_ai(SlowGeneral(fail_search=True))
        with patch('app.services.consultation.OTHER_CATEGORY_BUDGET_SECONDS', 0.01), \
                patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            response = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'})
        self.assertEqual(response.status_code, 502)

    def test_other_category_search_timeout_falls_back_to_general_answer(self):
        # 실제 GeminiService 에 가짜 클라이언트를 넣어, 검색 모델 호출만 시간 초과시키고 일반 답변은 성공시킨다.
        async def generate(model, contents, config):
            if model == 'search-model':
                await asyncio.sleep(1)
            return SimpleNamespace(text=json.dumps({'summary': '일반 안내'}, ensure_ascii=False))
        client = MagicMock()
        client.aio.models.generate_content = AsyncMock(side_effect=generate)
        self.use_ai(GeminiService('unused', 'test-model', retry_delay=0, client=client,
                                  search_model='search-model', search_timeout_ms=10))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            data = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'}).json()
        self.assertEqual(data['summary'], '일반 안내')
        self.assertEqual(data['sources'], [])
        self.assertIsNone(data.get('searchSuggestionsHtml'))
        self.assertEqual([c.kwargs['model'] for c in client.aio.models.generate_content.await_args_list],
                         ['search-model', 'test-model'])

    def test_other_category_falls_back_to_general_answer_when_search_fails(self):
        ai = self.use_ai(FakeAI(fail_search=True))
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': '/nonexistent/test.sqlite3'}):
            data = self.client.post('/api/consultations/result', json={**REQUEST, 'category': '기타'}).json()
        self.assertEqual(data['summary'], '일반 안내')
        self.assertEqual(data['precedents'], [])
        self.assertEqual(data['sources'], [])
        self.assertIsNone(data.get('searchSuggestionsHtml'))
        self.assertTrue(data['notice'].startswith('판례 근거 없음'))
        self.assertEqual([c[0] for c in ai.calls], ['search', 'general'])


class QuestionTests(ApiTestCase):
    def test_generated_questions_keep_fixed_third(self):
        ai = self.use_ai(FakeAI())
        data = self.client.post('/api/consultations/questions', json={**REQUEST, 'description': '연락처 010-1234-5678 로 받았어요'}).json()
        self.assertEqual(data['mode'], 'generated')
        self.assertEqual(data['questions'][2], '지금 가장 먼저 정리하고 싶은 것은 무엇인가요?')
        sent = ai.calls[0][1]
        self.assertNotIn('010-1234-5678', json.dumps(sent, ensure_ascii=False))

    def test_question_generation_failure_uses_template(self):
        self.use_ai(FakeAI(fail_generate=True))
        data = self.client.post('/api/consultations/questions', json=REQUEST).json()
        self.assertEqual(data['mode'], 'template')
        self.assertEqual(data['questions'][0], '약속한 급여와 지급일을 확인할 수 있나요?')

    def test_hanging_gemini_still_returns_fallbacks(self):
        # 실제 GeminiService 에 응답하지 않는 클라이언트를 넣는다. 질문은 고정 질문으로, 결과는 TF-IDF 검색 후 재시도 오류로 끝나야 한다.
        async def hang(**kwargs):
            await asyncio.sleep(10)
        client = MagicMock()
        client.aio.models.generate_content = AsyncMock(side_effect=hang)
        client.aio.models.embed_content = AsyncMock(side_effect=hang)
        ai = self.use_ai(GeminiService('unused', 'test-model', dimensions=4, retry_delay=0, client=client))
        ai.generate_budget = ai.embed_query_budget = 0.05
        self.assertEqual(self.client.post('/api/consultations/questions', json=REQUEST).json()['mode'], 'template')
        path = self.make_index([record()], FakeEmbedder())
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            response = self.client.post('/api/consultations/result', json=REQUEST)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['mode'], 'retrieval')
        self.assertEqual(response.json()['searchMethod'], 'tfidf')
        self.assertEqual(response.json()['precedents'][0]['id'], 'fixture-1')
        self.assertEqual(client.aio.models.embed_content.await_count, 1)

    def test_questions_are_paired_with_answers(self):
        path = self.make_index([record()])
        ai = self.use_ai(FakeAI())
        body = {**REQUEST, 'questions': ['계약서를 받으셨나요?'], 'answers': ['아니요']}
        with patch.dict(os.environ, {'CONSULTATION_MODE': 'rag', 'VECTOR_DB_PATH': str(path)}):
            self.client.post('/api/consultations/result', json=body)
        situation = ai.calls[-1][1]
        self.assertEqual(situation['followUp'], [{'question': '계약서를 받으셨나요?', 'answer': '아니요'}])


class DataScriptTests(unittest.TestCase):
    def test_preprocess_strips_full_body_and_skips_unreviewed(self):
        script = Path(__file__).resolve().parents[2] / 'data/scripts/preprocess.py'
        spec = importlib.util.spec_from_file_location('preprocess', script)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as folder:
            input = Path(folder) / 'input.jsonl'
            output = Path(folder) / 'output.jsonl'
            input.write_text(json.dumps({**record(), 'reviewed': True, '판례내용': 'DO NOT STORE'}) + '\n' + json.dumps({**record('skip'), 'reviewed': False}), encoding='utf-8')
            module.preprocess([input], output)
            content = output.read_text(encoding='utf-8')
            self.assertNotIn('DO NOT STORE', content)
            self.assertNotIn('skip', content)


if __name__ == '__main__':
    unittest.main()
