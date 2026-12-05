"""GeminiService 단위 시험. 실제 API 대신 가짜 클라이언트를 넣어 한도를 쓰지 않는다."""
import asyncio
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import numpy as np
from google.genai import errors, types

from app.services.gemini import (EMBED_QUERY_BUDGET_SECONDS, GENERATE_BUDGET_SECONDS, AiUnavailable, GeminiService,
                                 normalize_web_url)
from helpers import record


def text_response(payload):
    return SimpleNamespace(text=json.dumps(payload, ensure_ascii=False))


def quota_error():
    return errors.ClientError(429, {'error': {'code': 429, 'message': 'quota', 'status': 'RESOURCE_EXHAUSTED'}})


def service(generate=None, embed=None):
    client = MagicMock()
    client.aio.models.generate_content = AsyncMock(side_effect=generate)
    client.aio.models.embed_content = AsyncMock(side_effect=embed)
    return GeminiService('unused', 'test-model', dimensions=3, retry_delay=0, client=client, search_model='search-model'), client


def client_error(code, status):
    return errors.ClientError(code, {'error': {'code': code, 'message': status, 'status': status}})


SUGGESTIONS_HTML = '<style>.chip{}</style><div class="chip"><a href="https://www.google.com/search?q=x">x</a></div>'


def grounded_response(text, uris, suggestions=SUGGESTIONS_HTML):
    """실제 SDK 응답 타입(google.genai.types)으로 grounding 응답을 만든다."""
    chunks = [types.GroundingChunk(web=types.GroundingChunkWeb(uri=uri, title=f'title-{i}')) for i, uri in enumerate(uris)]
    entry = types.SearchEntryPoint(rendered_content=suggestions) if suggestions is not None else None
    return types.GenerateContentResponse(candidates=[types.Candidate(
        content=types.Content(role='model', parts=[types.Part(text=text)]),
        grounding_metadata=types.GroundingMetadata(grounding_chunks=chunks, search_entry_point=entry))])


class GeminiServiceTests(unittest.TestCase):
    def test_retries_once_after_quota_error(self):
        ai, client = service(generate=[quota_error(), text_response({'summary': '요약', 'citedIds': ['fixture-1']})])
        answer = asyncio.run(ai.generate_answer({}, [record()]))
        self.assertEqual(answer.citedIds, ['fixture-1'])
        self.assertEqual(client.aio.models.generate_content.await_count, 2)

    def test_unknown_citation_rejected_after_retry(self):
        bad = text_response({'summary': '요약', 'citedIds': ['invented']})
        ai, client = service(generate=[bad, bad])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_answer({}, [record()]))
        self.assertEqual(client.aio.models.generate_content.await_count, 2)

    def test_evidence_sent_without_source_url_or_case_number(self):
        ai, client = service(generate=[text_response({'summary': '요약', 'citedIds': ['fixture-1']})])
        asyncio.run(ai.generate_answer({'description': '상황'}, [record()]))
        sent = json.loads(client.aio.models.generate_content.await_args.kwargs['contents'])
        self.assertEqual(set(sent['precedents'][0]), {'id', 'title', 'court', 'judgmentDate', 'summary'})

    def test_questions_must_be_two_distinct(self):
        ai, _ = service(generate=[text_response({'questions': ['같은 질문인가요?', '같은 질문인가요?']}),
                                  text_response({'questions': ['첫 질문인가요?', '둘째 질문인가요?']})])
        self.assertEqual(asyncio.run(ai.generate_questions({})), ['첫 질문인가요?', '둘째 질문인가요?'])

    def test_embed_query_normalizes_and_checks_dimensions(self):
        ok = SimpleNamespace(embeddings=[SimpleNamespace(values=[3.0, 4.0, 0.0])])
        ai, _ = service(embed=[ok])
        vector = asyncio.run(ai.embed_query('질의'))
        self.assertTrue(np.allclose(vector, [0.6, 0.8, 0.0]))
        wrong = SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0, 0.0])])
        ai, _ = service(embed=[wrong, wrong])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.embed_query('질의'))



class LawyerGuideTests(unittest.TestCase):
    """답변과 함께 받는 lawyer 값. 틀린 값은 재시도하지 않고 그 값만 버린다."""

    def answer(self, lawyer):
        ai, client = service(generate=[text_response({'summary': '요약', 'citedIds': ['fixture-1'], 'lawyer': lawyer})])
        return asyncio.run(ai.generate_answer({}, [record()])), client

    def test_schema_limits_field_to_seventeen_codes(self):
        _, client = self.answer(None)
        config = client.aio.models.generate_content.await_args.kwargs['config']
        lawyer = config.response_json_schema['properties']['lawyer']
        self.assertEqual(len(lawyer['properties']['field']['enum']), 17)
        self.assertIn('C0108(임대차)', config.system_instruction)

    def test_valid_lawyer_kept(self):
        answer, _ = self.answer({'field': 'C0108', 'reason': '보증금 문제예요.', 'questions': ['보증금은 언제 받나요?'],
                                 'documents': ['임대차계약서']})
        self.assertEqual(answer.lawyer.field, 'C0108')
        self.assertEqual(answer.lawyer.reason, '보증금 문제예요.')

    def test_malformed_lawyer_dropped_without_retry(self):
        for bad in ('C0108', ['x'], {'field': 'C0108', 'reason': 3, 'questions': 'x', 'documents': None}):
            with self.subTest(bad=bad):
                answer, client = self.answer(bad)
                self.assertEqual(answer.summary, '요약')
                self.assertEqual(client.aio.models.generate_content.await_count, 1)
        answer, _ = self.answer({'field': 'C0108', 'reason': 3, 'questions': 'x', 'documents': None})
        self.assertEqual((answer.lawyer.field, answer.lawyer.reason, answer.lawyer.questions), ('C0108', None, []))
        self.assertIsNone(self.answer('C0108')[0].lawyer)

    def test_unknown_field_drops_reason(self):
        answer, _ = self.answer({'field': 'C0201', 'reason': '상사 문제예요.', 'questions': [], 'documents': ['계약서']})
        self.assertIsNone(answer.lawyer.field)
        self.assertIsNone(answer.lawyer.reason)
        self.assertEqual(answer.lawyer.documents, ['계약서'])

    def test_banned_words_and_contacts_dropped(self):
        answer, _ = self.answer({'field': 'C0301', 'reason': '최고의 형사 분야예요.', 'questions': [
            '이 분야 추천 변호사가 있나요?', '전문변호사를 찾아야 하나요?', '02-123-4567 로 연락해도 되나요?', '김철수 변호사에게 물어볼까요?',
            '고소는 언제 하나요?', '합의는 어떻게 하나요?', '처벌은 어떻게 되나요?', '고소는 언제 하나요?'],
            'documents': ['관리사무소 민원 기록', '우수한 사례 자료']})
        self.assertEqual(answer.lawyer.field, 'C0301')
        self.assertIsNone(answer.lawyer.reason)
        self.assertEqual(answer.lawyer.questions, ['고소는 언제 하나요?', '합의는 어떻게 하나요?', '처벌은 어떻게 되나요?'])
        self.assertEqual(answer.lawyer.documents, ['관리사무소 민원 기록'])

    def assert_filtered(self, dropped, kept):
        from app.schemas import _clean
        for text in dropped:
            with self.subTest(dropped=text):
                self.assertIsNone(_clean(text, 100))
        for text in kept:
            with self.subTest(kept=text):
                self.assertEqual(_clean(text, 100), text)

    def test_any_item_with_lawyer_word_dropped(self):
        # 허용 표현에 이름을 붙이는 우회까지 막으려고 '변호사'가 들어간 항목은 모두 버린다(프롬프트도 이 낱말을 금지한다).
        self.assert_filtered(
            ['홍길동 변호사와 상담하세요', '김 변호사에게 상담하세요', '박변호사 선임 비용', '국선변호사 홍길동에게',
             '변호사 상담: 홍길동', '김 변호사 선임 비용', '국선변호사 홍길동에게 문의하세요.', '변호사 홍길동에게 문의하세요.',
             '국선 변호사를 신청할 수 있나요?', '변호사에게 어떤 자료를 보여 줘야 하나요?'],
            ['상담할 때 어떤 자료를 보여 줘야 하나요?', '관리사무소 민원 기록'])

    def test_phone_numbers_dropped_by_digits(self):
        self.assert_filtered(
            ['연락처 0212345678', '문의: 1588-1234, 평일에 전화하세요.', '031-1234567', '010-12345678',
             '+82-10-1234-5678', '+82 2 123 4567', '02–123–4567', '02/123/4567', '1588–1234',
             '1588/1234 로 문의', '1588.1234', '1588 1234', '1588-1234 일반 상담', '1644-1234 건강 상담',
             '1588-1234원', '15881234 번호로 거세요', '(02)123-4567', '010 1234 5678', '01012345678',
             '2026.11.01 010-1234-5678 연락', '상담 전화 1588-0000'],
            ['1998-2003 재직 증명서', '보증금 100000000원 이체 내역', '15000000원 보증금 계약서', '20000000원 차용증',
             '1588명 피해자 명단', '1,500,000원 이체 내역', '보증금 3000만원 계약서', '2026.11.01 계약서',
             '2026-11-01 내용증명', '사건번호 2026가단12345 판결문'])

    def test_dates_and_amount_ranges_not_phone(self):
        # 완전한 날짜와 날짜 범위는 판단에서 빼고, '만·천·억'이 붙은 금액 범위와 '원'이 붙은 8자리 금액은 통과시킨다.
        # 숫자와 '원' 사이에 공백이 있으면 단위로 보지 않는다(8차 검토: '15881234 원만 합의'를 막으려는 결정).
        self.assert_filtered(
            ['2024.01.01 0212345678 연락', '1588-1234원', '15000000 원 보증금 계약서'],
            ['계약기간 2024.01.01-2025.01.01', '2026-01-01 20000원 송금 내역', '2024. 1. 1. 계약서', '손해액 1500-2000만 원 견적서',
             '1600/1800만 원 차액 계산서'])

    def test_phone_shapes_dropped(self):
        self.assert_filtered(
            # 붙여 쓴 대표번호
            ['15881234 일반 상담', '상담 대표전화 15881234 일반 상담', '15881234원본 확인',
             # 050X 12자리와 +82
             '0507-1234-5678', '050712345678', '+82-507-1234-5678', '+821012345678',
             # 18xx
             '1899-1234 상담', '1800 1234 로 문의', '18001234 문의',
             # 전각 숫자·여러 대시
             '０２－１２３－４５６７', '１５８８－１２３４', '０１０１２３４５６７８', '010‐1234‐5678',
             '02−123−4567', '02‑123‑4567'],
            ['1588명 피해자 명단', '2026가단12345 판결문', '보증금 3000만원 계약서'])

    def test_digit_spans_judged_as_a_whole(self):
        # 숫자 덩어리 전체가 날짜일 때만 날짜로 보고, 금액은 덩어리 바로 뒤가 단위 낱말 전체일 때만 본다.
        self.assert_filtered(
            ['상담하려면 1588-1234만 누르세요', '1588-1234 만기', '1600-1234 억울한', '15881234 원하시면 연락하세요',
             '상담 전화 010-1234-2024. 1. 5. 상담 기록', '당일 연락처 2024.01.01010-1234-5678', '2024. 3. 02-1234-5678',
             '2024-01-02-123-4567', '02(1234)5678', '0101234-5678', '+82-1012345678', '상담 010-1234-5678 20000원',
             '010 1234 5678원', '0505-123-4567 상담', '070-1234-5678 문의'],
            ['계약일 2024.01.01 15000000원 보증금 계약서', '계약기간 2024.01.01-2025.01.01', '2026-01-01 20000원 송금 내역',
             '손해액 1500-2000만 원 견적서', '1998-2003 재직 증명서', '사건번호 2026가단12345 판결문', '민법 제750조 손해배상',
             '우편번호 06236 주소 확인', '1,500,000원 이체 내역', '1588명 피해자 명단', '채권최고액', '최고장 사본',
             '2024-01-01 10:30 통화 기록', '2024.01.01. 14:00 계약 체결', '2024.01.01 - 2025.01.01 계약기간',
             '보증금 20000원을 보냈나요?'])

    def test_date_step_needed(self):
        # 날짜 단계가 없으면 날짜 범위의 숫자열(2024010120250101)이 010 번호 모양이 되어 버려진다.
        from app.schemas import _clean
        for text in ('계약기간 2024.01.01-2025.01.01', '2024.01.01 2024.10.11 내용증명'):
            with self.subTest(text=text):
                self.assertEqual(_clean(text, 100), text)

    def test_nfd_lawyer_word_dropped(self):
        import unicodedata
        self.assert_filtered([unicodedata.normalize('NFD', '홍길동 변호사'), unicodedata.normalize('NFD', 'OO 법률사무실')], [])

    def test_ro_pum_only_when_word_ends(self):
        self.assert_filtered(['로 펌 상담 내역', 'OO로펌 견적서', 'OO 로 펌', '한빛 로 펌에서 상담하세요', '태평양 로 펌으로 연락하세요'],
                             ['배수로 펌프 수리 견적서', '누수로 펌프', '관리사무소로 펌프실'])

    def test_amounts_with_particles_not_phone(self):
        # 대표번호는 숫자 묶음 단위로만 보고, 금액 단위 뒤 조사·어미가 붙어도 금액으로 본다.
        self.assert_filtered(
            ['1588-1234원과 이자', '상담 1588-1234 정도', '15881234 문의', '01012345678원이에요'],
            ['보증금은 15000000원입니다', '15000000원과 이자', '150000000원까지 돌려받을 수 있나요?', '보증금이 160000000원이에요.',
             '보증금 150000000 반환 요구서', '15881234원을 보냈나요?', '18001234원짜리 계약', '16001234원 정도', '15881234원가량',
             '15881234명이 피해를 봤나요?', '1588명이 서명했나요?', '15881234만 원 차용증',
             '1588억 원 규모', '1600천 원을 받았나요?'])

    def test_amount_unit_blocks_only_non_unit_words(self):
        # 단위 뒤 조사·어미는 무엇이든 통과시키고, 단위가 아닌 낱말이 되는 글자만 막는다.
        self.assert_filtered(
            ['15881234 원하시면 연락하세요', '15881234원본 확인', '15881234원고 측 연락처', '15881234 원만한 합의',
             '15881234명의 계좌', '15881234 명절 상담', '15881234 명함 확인'],
            ['보증금이 15000000원인가요?', '보증금 16000000원이라면 어떻게 하나요?', '보증금 15000000원까지는 돌려받았어요',
             '15000000원이었나요?', '15881234원밖에 못 받았어요', '1588명이 서명했나요?'])

    def test_unit_only_before_particle(self):
        # 단위 바로 뒤가 조사·어미 시작 글자이거나 한글이 아닐 때만 단위로 본다. 단위 글자로 시작하는 낱말은 번호로 판단한다.
        self.assert_filtered(
            ['대표전화 15881234 원격 상담 가능', '15881234원격 상담', '16001234 원스톱 상담', '문의 15881234 원룸 계약 상담',
             '15881234 원장 직통', '15881234 원활한 상담', '15881234 명예훼손 상담', '15881234 명쾌한 답변', '15881234 명확한 안내',
             '상담 전화 18991234 명동 지점', '1588-1234만 원격 상담', '15881234만 원격 상담', '2024.01.01 15881234원격 상담',
             # 한계: '명의'는 단위로 보지 않으므로(15881234명의 계좌) 대표번호 모양 인원수 뒤 '의'도 막힌다.
             '16000000명의 정보가 유출됐나요?'],
            ['15000000원어치 물건', '15000000원씩 나눠 받았나요?', '15000000원의 보증금', '15000000원대 손해',
             '15000000원일까요?', '15000000원조차 못 받았어요', '보증금 15000000원 정도'])

    def test_zero_leading_number_not_amount(self):
        # 금액은 0으로 시작하지 않으므로 0 앞자리 숫자는 단위가 붙어도 번호로 판단한다.
        self.assert_filtered(['01012345678 원만 합의', '01012345678 명의 계좌', '0212345678원', '010-1234-5678만 원'],
                             ['보증금 15000000원', '우편번호 06236 주소 확인'])

    def test_middle_dot_separator(self):
        self.assert_filtered(['010·1234·5678로 상담하세요', '상담 02·1234·5678', '상담 1588·1234', '010•1234•5678 문의',
                              '010・1234・5678', '010‧1234‧5678', '010ㆍ1234ㆍ5678로 상담하세요',
                              '010∙1234∙5678', '010⋅1234⋅5678', '010―1234―5678',
                              '1588·1234원', '1588·1234 조회', '2024.02.01·010-1234-5678'],
                             ['개인 파산·회생 서류', '임대차·부동산 계약서', 'OO동 1588-12번지 등기부등본'])

    def test_middle_dot_list_judged_per_item(self):
        # 가운뎃점으로 나뉜 항목이 모두 날짜이거나, 모두 숫자이고 뒤에 '만·천·억 원'·'년'·'조'가 오면 나열로 본다.
        self.assert_filtered([], ['녹음 일자 2024.02.01·2024.02.02 확인', '제1588·1589조', '견적서에 적힌 1500·1600만 원의 차이',
                                  '1592·1597년 자료', '민법 제750·751조에 따른 손해배상'])

    def test_contact_context_blocks_before_unit_and_list(self):
        # 숫자 덩어리 바로 앞에 연락 낱말이 있으면 번호 모양은 단위·나열 예외 없이 막는다.
        self.assert_filtered(
            ['대표전화 15881234 명도소송 상담', '문의 15881234 명도 절차를 안내합니다', '상담전화 15881234 원가 분쟁 상담',
             '문의 1588·1234 조의금 반환 상담', '대표전화 1588·1234 조부모 면접교섭 상담', '전화 15881234원', '연락처: 1588·1589조',
             '고객센터 010·1234·5678', '콜센터는 1588·1234만 원'],
            ['문의 2024.01.01 계약서', '상담 문의 내용 정리', '전화 녹음 2024.02.01·2024.02.02 확인'])

    def test_unit_glued_to_number_only(self):
        # 단위는 숫자에 바로 붙을 때만 인정한다. '만·천·억' 뒤 공백 '원'만 허용한다.
        self.assert_filtered(
            ['15881234 원만 합의', '15881234 명이 피해', '1588·1234 년', '1588·1589 조', '15881234 원'],
            ['1500·1600만 원의 차이', '15881234만 원 차용증', '1588억 원 규모', '보증금 15000000원 정도'])

    def test_unit_rest_of_word_must_be_particle(self):
        # 단위 뒤 첫 글자가 아니라 어절 끝까지 조사·어미인지 본다.
        self.assert_filtered(
            ['15881234원만한 합의', '15881234명도소송', '15881234원장님 직통', '15881234명중독'],
            ['16000000명한테 보낸 통지서', '보증금 15000000원치 영수증', '15000000원선', '보증금이 15000000원인가요?',
             '보증금 16000000원이라면 어떻게 하나요?', '보증금 15000000원까지는 돌려받았어요', '15000000원이었나요?',
             '15881234원밖에 못 받았어요', '15000000원어치 물건', '15000000원씩 나눠 받았나요?', '15000000원의 보증금',
             '15000000원대 손해', '15000000원일까요?', '15000000원조차 못 받았어요', '15881234원가량', '1588명이 서명했나요?'])

    def test_more_particles_and_endings_kept(self):
        # '만큼·으론·밖엔' 조사와 '였·이었' 어미도 단위 뒤에 올 수 있다. 단위 글자로 시작하는 낱말은 계속 막는다.
        self.assert_filtered(
            ['15881234원만한 합의', '15881234 원만한 합의', '15881234원격 상담', '대표전화 15881234 원격 상담 가능'],
            ['보증금 15000000원만큼은 돌려받을 수 있나요?', '합의금 15000000원으론 치료비가 부족합니다',
             '보증금 15000000원밖엔 돌려받지 못했어요', '보증금 15000000원짜리였는데 계약서를 분실했어요',
             '보증금 15000000원이었는데 돌려받지 못했어요'])

    def test_contact_word_needs_boundary(self):
        # 연락 낱말은 앞이 공백·문장 시작·구두점일 때만 본다('합의문의'의 '문의'는 연락 낱말이 아니다).
        self.assert_filtered(['(문의) 1588·1234 조의금 반환 상담', '상담,전화 15881234원'],
                             ['합의문의 15000000원', '합의문의 15881234원 조항'])

    def test_contact_word_inside_compound(self):
        # 경계는 '문의'에만 둔다. '전화·연락처·센터·번호'는 '유선전화'·'긴급연락처'처럼 낱말 안에 있어도 연락 낱말이다.
        self.assert_filtered(['유선전화 15881234원', '휴대전화 15881234원', '상담문의 15881234원', '긴급연락처 15881234원',
                              '휴대전화 1588·1589조', '휴대전화 15000000원짜리',
                              '상담센터 15881234원', '안내번호 15881234원'],
                             ['합의문의 15000000원', '판결문의 15000000원', '조문의 15000000원', '질문의 15000000원',
                              '계약문의 15000000원'])

    def test_unit_rest_runs_in_linear_time(self):
        # 겹치는 조사('이'+'나')를 정규식으로 반복하면 지수 시간으로 역추적한다(9차 검토: 66자 약 14초). 끝에서 실패하는 긴 입력도 빨라야 한다.
        import time
        from app.schemas import _clean, sanitize_lawyer
        particles = '이나에서까지만큼으론밖엔짜리'
        texts = ['15881234원' + '이나' * 300 + '격' * 6, '15881234원' + '이나' * 300,
                 '15881234원' + (particles * 20)[:104] + '격' * 6, '15881234원' + (particles * 20)[:110]]
        for text in texts:
            with self.subTest(length=len(text), tail=text[-1]):
                start = time.perf_counter()
                _clean(text, 1000)
                sanitize_lawyer({'field': 'C0108', 'reason': text[:120], 'questions': [text[:100]], 'documents': [text[:60]]})
                self.assertLess(time.perf_counter() - start, 0.1)
        self.assertIsNone(_clean('15881234원' + '이나' * 50 + '격' * 6, 1000))
        self.assertIsNotNone(_clean('15000000원' + '이나' * 50, 1000))

    def test_descending_or_glued_list_is_phone(self):
        # 가운뎃점 나열은 항목이 커지는 차례일 때만 나열로 본다(1588·1234는 번호). 이메일 판정도 가운뎃점을 점으로 본다.
        self.assert_filtered(
            ['1588·1234년', '1588·1234조', '1588·1234만 원', '02·1234·5678년', 'counsel@example·org'],
            ['제1588·1589조', '견적서에 적힌 1500·1600만 원의 차이', '1592·1597년 자료', '민법 제750·751조에 따른 손해배상',
             '녹음 일자 2024.02.01·2024.02.02 확인', '개인 파산·회생 서류', '임대차·부동산 계약서'])

    def test_zero_leading_amount_range_dropped(self):
        self.assert_filtered(['021234-5678만 원'], [])

    def test_parenthesized_time_stamp(self):
        # 숫자 덩어리에 닫는 괄호가 들어오지 않으므로, 이 분기가 없으면 날짜+괄호 시각이 번호 모양이 된다.
        from app.schemas import _FULL_DATE
        texts = ['녹화 2024.02.01(15:00:30) 원본', '녹화 2024.02.01 (15:00-16:00) 원본', '2024.01.05(14:00:00)',
                 '영상 2024.02.01(15:00) 촬영']
        self.assert_filtered([], texts)
        for span in ('2024.02.01(15:00:30', '2024.01.05(14:00:00'):
            with self.subTest(span=span):
                self.assertTrue(_FULL_DATE.fullmatch(span))

    def test_date_glued_to_phone_dropped_by_rule(self):
        # 날짜 뒤에 번호가 붙어 한 덩어리가 되면 날짜로 보지 않고 숫자 묶음 규칙으로 번호를 찾는다.
        from app.schemas import _FULL_DATE, _has_phone
        self.assertIsNone(_FULL_DATE.fullmatch('2024.01.01010-1234-5678'))
        self.assertTrue(_has_phone('2024.01.01010-1234-5678'))

    def test_time_ranges_not_phone(self):
        self.assert_filtered(
            ['14:00 010-1234-5678 연락'],
            ['근무시간 15:00-18:00', '16:30-19:00', '18:00-22:00 소음 녹음', '2024.01.05 14:00-15:00 통화 녹음',
             '영상 2024.02.01(15:00) 촬영', '2024.01.01 10:30:15 통화 기록', '15:00:00-18:00:30 소음 녹음'])

    def test_zero_prefix_from_group_start_only(self):
        # 0 앞자리 번호는 숫자 묶음이 시작하는 자리에서만 찾는다(연도 안의 0 부터 번호를 만들지 않는다).
        self.assert_filtered(
            ['011-123-4567', '상담 전화 060-700-1234', '0607001234 문의'],
            ['2026-01-01 14시 통화 녹음', '2024.03.05 22시 소음 측정 기록', '2024.01-2024.06 급여명세서', '2024.01.01-12.31 계약기간',
             '접수번호 2024-01234567', '2024.10.01 1500000'])

    def test_email_dropped(self):
        self.assert_filtered(['상담 문의 counsel@example.org', '자료는 help.desk@law-office.co.kr 로 보내세요'],
                             ['이메일 내역 캡처', '메일로 받은 계약서'])

    def test_nfd_banned_word_dropped(self):
        import unicodedata
        self.assert_filtered([unicodedata.normalize('NFD', '추천 자료')], [])

    def test_lawyer_and_office_words_dropped(self):
        self.assert_filtered(
            ['담당 변호인 홍길동에게 상담을 요청하세요', '홍길동 변호인에게 상담하세요', '국선변호인 선정 결정문', '김앤장 법률 사무소 연락처',
             '법률사무실 상담 기록', '법무 법인 안내문', '로 펌 상담 내역', 'OO로펌 견적서'],
            ['관리사무소 민원 기록', '사무실 임대차계약서'])

    def test_prompt_forbids_lawyer_and_office_words(self):
        from app.services.gemini import ANSWER_PROMPT
        for word in ('"변호사"', '"변호인"', '"법률사무소"', '"법률사무실"', '"법무법인"', '"로펌"', '상담에서 물어볼 질문', '이메일 주소'):
            self.assertIn(word, ANSWER_PROMPT)

    def test_promotional_words_only_in_ad_form(self):
        self.assert_filtered(
            ['최고의 선택이에요.', '이 분야 최고예요.', '업계 최고 수준', '우수한 사례 자료', '추천 자료', '김앤장 법률사무소 연락처',
             '법무법인 안내문', '로펌 상담 내역'],
            ['최고장 사본', '이행 최고서를 보냈나요?', '채권최고액', '근저당권의 채권최고액을 확인했나요?', '최고금리',
             '최고이자율', '최고 형량은 어떻게 되나요?', '우수관 누수 사진'])

    def test_reason_filtered_with_same_rules(self):
        answer, _ = self.answer({'field': 'C0108', 'reason': '박변호사가 잘 아는 분야예요.', 'questions': ['보증금은 언제 받나요?'],
                                 'documents': []})
        self.assertEqual(answer.lawyer.field, 'C0108')
        self.assertIsNone(answer.lawyer.reason)

    def test_schema_limits_items_to_three(self):
        _, client = self.answer(None)
        lawyer = client.aio.models.generate_content.await_args.kwargs['config'].response_json_schema['properties']['lawyer']
        self.assertEqual(lawyer['properties']['questions']['maxItems'], 3)
        self.assertEqual(lawyer['properties']['documents']['maxItems'], 3)

    def test_general_schema_includes_lawyer(self):
        ai, client = service(generate=[text_response({'summary': '일반'})])
        asyncio.run(ai.generate_general_answer({}))
        config = client.aio.models.generate_content.await_args.kwargs['config']
        self.assertIn('lawyer', config.response_json_schema['properties'])
        self.assertIn('lawyer', config.response_json_schema['required'])
        self.assertIn('C0108(임대차)', config.system_instruction)

    def test_lawyer_field_is_enum_of_seventeen_codes(self):
        from app.schemas import LAWYER_FIELDS, LawyerGuide
        from pydantic import ValidationError as PydanticError
        enum = LawyerGuide.model_json_schema()['properties']['field']['anyOf'][0]['enum']
        self.assertEqual(enum, list(LAWYER_FIELDS))
        with self.assertRaises(PydanticError):
            LawyerGuide(field='C9999')

    def test_general_answer_also_carries_lawyer(self):
        ai, _ = service(generate=[text_response({'summary': '일반', 'lawyer': {'field': 'C0101', 'reason': '민사 문제예요.',
                                                                              'questions': [], 'documents': []}})])
        self.assertEqual(asyncio.run(ai.generate_general_answer({})).lawyer.field, 'C0101')


class TimeBudgetTests(unittest.TestCase):
    """Gemini가 응답하지 않아도 재시도 포함 전체 대기가 상한 안에 끝나 대체 응답을 앱 제한(60초) 안에 줄 수 있다."""

    def test_budgets_fit_app_limit(self):
        # 상담 결과 요청은 질의 임베딩 → 답변 생성을 차례로 부른다. 앱 제한 60초보다 여유 있게 작아야 한다.
        self.assertLessEqual(EMBED_QUERY_BUDGET_SECONDS + GENERATE_BUDGET_SECONDS, 55)

    def test_hanging_generate_stops_at_budget(self):
        async def hang(**kwargs):
            await asyncio.sleep(10)
        ai, client = service(generate=hang)
        ai.generate_budget = 0.05
        started = time.monotonic()
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_questions({}))
        self.assertLess(time.monotonic() - started, 0.5)

    def test_slow_first_attempt_leaves_time_for_retry(self):
        calls = []

        async def first_slow(**kwargs):
            calls.append(1)
            if len(calls) == 1:
                raise quota_error()
            return text_response({'questions': ['첫 질문인가요?', '둘째 질문인가요?']})
        ai, _ = service(generate=first_slow)
        ai.generate_budget = 1
        self.assertEqual(len(asyncio.run(ai.generate_questions({}))), 2)

    def test_retry_delay_never_exceeds_budget(self):
        # 1차 시도가 예산을 다 쓰면 재시도 대기(retry_delay)를 하지 않고 바로 끝내야 한다.
        async def hang(**kwargs):
            await asyncio.sleep(10)
        for kind in ('generate', 'embed'):
            with self.subTest(kind=kind):
                ai, client = service(**{kind: hang})
                ai.retry_delay = 1
                ai.generate_budget = ai.embed_query_budget = 0.05
                call = ai.generate_questions({}) if kind == 'generate' else ai.embed_query('질의')
                started = time.monotonic()
                with self.assertRaises(AiUnavailable):
                    asyncio.run(call)
                self.assertLess(time.monotonic() - started, 0.5)
                method = client.aio.models.generate_content if kind == 'generate' else client.aio.models.embed_content
                self.assertEqual(method.await_count, 1)

    def test_retry_skipped_when_delay_would_pass_deadline(self):
        # 1차가 빨리 실패해도 남은 시간이 retry_delay 이하면 재시도하지 않는다.
        ai, client = service(generate=[quota_error(), text_response({'questions': ['첫 질문인가요?', '둘째 질문인가요?']})])
        ai.retry_delay = 1
        ai.generate_budget = 0.5
        started = time.monotonic()
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_questions({}))
        self.assertLess(time.monotonic() - started, 0.5)
        self.assertEqual(client.aio.models.generate_content.await_count, 1)

    def test_hanging_embed_query_stops_at_budget(self):
        async def hang(**kwargs):
            await asyncio.sleep(10)
        ai, _ = service(embed=hang)
        ai.embed_query_budget = 0.05
        started = time.monotonic()
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.embed_query('질의'))
        self.assertLess(time.monotonic() - started, 0.5)


class SearchAnswerTests(unittest.TestCase):
    """기타 분야 웹 검색: 성공하면 출처를 담고, 실패·한도 초과·접근 거부는 재시도 없이 AiUnavailable(일반 답변으로 대체)."""

    def test_success_uses_search_model_with_google_search_and_returns_sources(self):
        uris = ['https://a.example/1', 'https://a.example/1', 'http://plain.example', 'HTTPS://B.Example/2',
                'https://law.go.kr@evil.example/x', 'https://']
        ai, client = service(generate=[grounded_response(' 안내 ', uris)])
        answer = asyncio.run(ai.generate_search_answer({'description': '상황'}))
        self.assertEqual(answer.summary, '안내')
        self.assertEqual([s.url for s in answer.sources], ['https://a.example/1', 'https://b.example/2'])
        self.assertEqual(answer.sources[0].title, 'title-0')
        self.assertEqual(answer.suggestionsHtml, SUGGESTIONS_HTML)
        kwargs = client.aio.models.generate_content.await_args.kwargs
        self.assertEqual(kwargs['model'], 'search-model')
        self.assertIsNotNone(kwargs['config'].tools[0].google_search)

    def test_answer_without_search_suggestions_is_failure(self):
        for suggestions in (None, '   '):
            with self.subTest(suggestions=suggestions):
                ai, _ = service(generate=[grounded_response('안내', ['https://a.example/1'], suggestions)])
                with self.assertRaises(AiUnavailable):
                    asyncio.run(ai.generate_search_answer({}))

    def test_answer_without_grounding_sources_is_failure(self):
        ai, _ = service(generate=[grounded_response('안내', [])])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_search_answer({}))

    def test_only_invalid_sources_is_failure(self):
        bad_uri = types.GroundingChunk.model_construct(web=types.GroundingChunkWeb.model_construct(uri=123, title='x'))
        response = grounded_response('안내', ['https://law.go.kr@evil.example/x', 'https://', 'http://plain.example'])
        response.candidates[0].grounding_metadata.grounding_chunks.append(bad_uri)
        ai, _ = service(generate=[response])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_search_answer({}))

    def test_blank_summary_is_failure(self):
        ai, _ = service(generate=[grounded_response('   ', ['https://a.example/1'])])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_search_answer({}))

    def test_timeout_is_failure(self):
        async def slow(**kwargs):
            await asyncio.sleep(1)
        ai, client = service()
        client.aio.models.generate_content = AsyncMock(side_effect=slow)
        ai.search_timeout = 0.01
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_search_answer({}))

    def test_access_denied_skips_search_for_the_process(self):
        for code, status in ((403, 'PERMISSION_DENIED'), (404, 'NOT_FOUND')):
            with self.subTest(code=code):
                ai, client = service(generate=[client_error(code, status)])
                for _ in range(2):
                    with self.assertRaises(AiUnavailable):
                        asyncio.run(ai.generate_search_answer({}))
                self.assertEqual(client.aio.models.generate_content.await_count, 1)

    def test_quota_error_does_not_block_next_search(self):
        ai, client = service(generate=[quota_error(), grounded_response('안내', ['https://a.example/1'])])
        with self.assertRaises(AiUnavailable):
            asyncio.run(ai.generate_search_answer({}))
        self.assertEqual(asyncio.run(ai.generate_search_answer({})).summary, '안내')

    def test_normalize_web_url(self):
        self.assertEqual(normalize_web_url('HTTPS://Example.COM/Path?q=1'), 'https://example.com/Path?q=1')
        self.assertEqual(normalize_web_url('https://example.com:8443/a'), 'https://example.com:8443/a')
        for bad in ('https://', 'http://example.com', 'https://user@example.com', 'https://law.go.kr@evil.example/x',
                    'https://example.com:99999', 'javascript:alert(1)', None, 123):
            with self.subTest(bad=bad):
                self.assertIsNone(normalize_web_url(bad))

    def test_quota_and_access_errors_fail_without_retry(self):
        for error in (quota_error(), client_error(403, 'PERMISSION_DENIED'), client_error(404, 'NOT_FOUND'),
                      errors.ServerError(500, {'error': {'code': 500, 'message': 'x', 'status': 'INTERNAL'}})):
            with self.subTest(code=error.code):
                ai, client = service(generate=[error])
                with self.assertRaises(AiUnavailable):
                    asyncio.run(ai.generate_search_answer({}))
                self.assertEqual(client.aio.models.generate_content.await_count, 1)


if __name__ == '__main__':
    unittest.main()
