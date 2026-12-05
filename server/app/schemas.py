"""요청·응답 형식 정의 (구 models.py)."""
import re
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Category = Literal['중고사기', '전세사기', '소음공해', '교통사고', '보이스피싱', '폭행', '임금체불', '명예훼손', '상속', '기타']
CATEGORIES = list(Category.__args__)
# 생성 실패 시 대체용 고정 질문. 앱 src/domain/model.ts 와 같은 순서·문구를 유지한다.
FIRST_QUESTIONS = ['거래 약속과 입금 내역이 남아 있나요?', '임대차 계약서를 가지고 있나요?', '소음이 발생한 날짜와 시간을 기록했나요?', '사고 당시 사진이나 영상이 있나요?', '상대방에게 돈이나 정보를 전달했나요?', '피해 상황을 확인할 자료가 있나요?', '약속한 급여와 지급일을 확인할 수 있나요?', '문제가 된 게시물이나 발언 기록이 있나요?', '가족관계와 재산 정보를 확인했나요?', '상황을 확인할 수 있는 자료가 있나요?']
SECOND_QUESTION = '상대방에게 상황을 알리거나 대화를 시도했나요?'
THIRD_QUESTION = '지금 가장 먼저 정리하고 싶은 것은 무엇인가요?'


# ---------- 상담 ----------

class ConsultationRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    category: Category
    date: date
    amount: str = Field(default='', max_length=12, pattern=r'^\d*$')
    description: str = Field(min_length=1, max_length=1000)
    answers: list[str] = Field(default_factory=list, max_length=3)
    # 선택 항목. 생성 질문을 쓰면 서버가 질문을 기억하지 않으므로, 앱이 보낸 질문과 답을 짝지어 AI에 전달한다.
    questions: list[str] = Field(default_factory=list, max_length=3)

    @field_validator('date')
    @classmethod
    def not_future(cls, value):
        if value > date.today():
            raise ValueError('발생일은 미래일 수 없습니다.')
        return value

    @field_validator('answers', 'questions')
    @classmethod
    def bound_items(cls, values):
        if any(len(v) > 1000 for v in values):
            raise ValueError('항목은 1,000자 이하이어야 합니다.')
        return values


class QuestionsResponse(BaseModel):
    questions: list[str] = Field(min_length=3, max_length=3)
    mode: Literal['generated', 'template']


class Precedent(BaseModel):
    id: str
    title: str
    caseNumber: str
    court: str
    judgmentDate: str
    summary: str
    sourceUrl: str
    cited: bool = False  # rag 모드에서 AI 답변이 근거로 인용한 판례


class WebSource(BaseModel):
    """기타 분야 웹 검색(Google Search grounding)이 참고한 웹 문서."""
    title: str
    url: str


# AI 가 고를 수 있는 '나의 변호사' 분야 17개(코드: 이름). 앱 src/domain/lawyer.ts 의 FIELDS 와 같은 목록이다.
LAWYER_FIELDS = {
    'C0108': '임대차', 'C0102': '부동산', 'C0111': '채권추심', 'C0107': '교통사고', 'C0106': '손해배상', 'C0105': '의료',
    'C0301': '형사 일반', 'C0302': '성폭력', 'C0303': '학교폭력', 'C0403': '이혼', 'C0402': '상속', 'C0401': '가사 일반',
    'C07': '노동', 'C0702': '산재', 'C0602': '개인 파산·회생', 'C0101': '민사 일반', 'C0501': '행정 일반',
}
LawyerField = Literal[tuple(LAWYER_FIELDS)]


class LawyerGuide(BaseModel):
    """도움받을 곳 카드에 쓰는 AI 작성 내용. 실제 변호사 정보는 담지 않고, 앱이 '나의 변호사' 검색 주소를 만든다."""
    field: LawyerField | None = None  # LAWYER_FIELDS 의 코드. 목록에 없으면 None
    reason: str | None = None  # field 를 고른 이유 한 문장. field 가 없으면 None
    questions: list[str] = Field(default_factory=list, max_length=3)
    documents: list[str] = Field(default_factory=list, max_length=3)


class ConsultationResult(BaseModel):
    mode: Literal['demo', 'retrieval', 'rag']
    summary: str
    precedents: list[Precedent] = Field(default_factory=list)
    notice: str
    # 판례 검색에 쓴 방식. 임베딩 장애로 TF-IDF로 대체되면 'tfidf' (보고서 13장).
    searchMethod: Literal['embedding', 'tfidf'] | None = None
    # 기타 분야를 웹 검색으로 답했을 때만 채운다.
    sources: list[WebSource] = Field(default_factory=list)
    # 웹 검색 답변과 함께 보여 줘야 하는 Google Search Suggestions HTML(searchEntryPoint.renderedContent).
    # Gemini API 약관상 웹 검색 답변은 이 Search Suggestions 와 함께 표시한다. 일반 답변으로 대체되면 null.
    searchSuggestionsHtml: str | None = None
    # AI 가 고른 변호사 분야와 상담 준비. AI 답변이 없거나 값이 모두 버려지면 null 이고, 앱은 상담 분야의 기본값을 쓴다.
    lawyer: LawyerGuide | None = None


# ---------- 변호사 찾기 ----------

# 이유·질문·자료에서 버리는 문장. 프롬프트가 이 항목들에 '변호사'라는 낱말을 쓰지 말라고 하므로,
# '변호사'가 들어간 항목은 모두 버린다('김 변호사', '변호사 상담: 홍길동'처럼 이름을 붙이는 우회를 막는다).
_LAWYER_WORD = '변호사'
# 광고성 표현과 법률 사무소. '최고'·'우수'는 광고 꼴만 막고 '최고장'·'채권최고액'·'최고 형량'·'우수관' 같은 말은 허용한다.
# '관리사무소'처럼 사건 자료에 흔한 말은 막지 않도록 법률 사무소를 가리키는 말만 막는다.
_BANNED = re.compile(
    r'추천|최고의|최고\s*(?:예요|에요|입니다|이다|다\b|로\s*꼽|수준|실력|전문|로펌)|업계\s*최고'
    r'|우수한|우수\s*(?:로펌|전문)|법무법인|법률\s*사무소|로펌'
)
# 전화번호 후보: 숫자와 구분자(하이픈·en/em dash·슬래시·점·공백·괄호)가 이어진 부분. 쉼표는 구분자로 보지 않는다.
_NUMBER_RUN = re.compile(r'\+?\(?\d[\d\s\-\u2013\u2014/.()]*\d|\d')
_GROUP = re.compile(r'\+?\d+')
# 숫자 바로 뒤에 붙으면 금액·수량으로 보는 단위
_UNIT_AFTER = re.compile(r'\s*(?:원|만|천|억|명|개|건|일|년|%)')
# 대표번호 앞자리. 19xx 는 연도(1998-2003 등)와 겹쳐 넣지 않는다.
_REPRESENTATIVE = ('15', '16', '18')


def _is_phone(digits: str, separated: bool, unit_after: bool) -> bool:
    """구분자를 지운 숫자열 하나가 전화번호인지. 0으로 시작하는 9~11자리, 대표번호(15·16·18로 시작하는 8자리)."""
    if digits.startswith('0') and 9 <= len(digits) <= 11:
        return True
    if len(digits) == 8 and digits.startswith(_REPRESENTATIVE):
        # 구분자가 있으면(1588-1234) 뒤 단위와 상관없이 번호, 붙여 쓴 8자리는 뒤에 금액 단위가 없을 때만 번호
        return separated or not unit_after
    return False


def _has_phone(text: str) -> bool:
    for run in _NUMBER_RUN.finditer(text):
        unit_after = bool(_UNIT_AFTER.match(text, run.end()))
        groups = _GROUP.findall(run.group())
        # 구분자로 나뉜 묶음을 이어 붙인 모든 구간을 본다(날짜 뒤에 번호가 오는 경우 등).
        for i in range(len(groups)):
            for j in range(i + 1, len(groups) + 1):
                part = groups[i:j]
                digits = ''.join(g.lstrip('+') for g in part)
                if part[0].startswith('+82'):
                    digits = '0' + digits[2:].lstrip('0')
                elif part[0].startswith('+'):
                    continue
                if _is_phone(digits, len(part) > 1, unit_after and j == len(groups)):
                    return True
    return False


def _clean(value, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = ' '.join(value.split())
    if not text or len(text) > limit or _LAWYER_WORD in text or _BANNED.search(text) or _has_phone(text):
        return None
    return text


def _clean_list(values, limit: int) -> list[str]:
    if not isinstance(values, list):
        return []
    kept = [text for text in (_clean(v, limit) for v in values) if text]
    return list(dict.fromkeys(kept))[:3]


def sanitize_lawyer(value) -> dict | None:
    """AI 가 준 lawyer 값을 걸러 낸다. 형식이 틀려도 오류를 내지 않고 틀린 값만 버린다(답변 전체는 살린다)."""
    if not isinstance(value, dict):
        return None
    field = value.get('field').strip() if isinstance(value.get('field'), str) else None
    field = field if field in LAWYER_FIELDS else None
    reason = _clean(value.get('reason'), 120) if field else None
    questions = _clean_list(value.get('questions'), 100)
    documents = _clean_list(value.get('documents'), 60)
    if not (field or questions or documents):
        return None
    return {'field': field, 'reason': reason, 'questions': questions, 'documents': documents}


# ---------- 생성형 AI 응답 (서버 내부 검증용) ----------

class _WithLawyer(BaseModel):
    lawyer: LawyerGuide | None = None

    @field_validator('lawyer', mode='before')
    @classmethod
    def drop_invalid_lawyer(cls, value):
        return sanitize_lawyer(value)


class GeneratedAnswer(_WithLawyer):
    summary: str = Field(min_length=1, max_length=6000)
    citedIds: list[str] = Field(min_length=1, max_length=3)


class GeneralAnswer(_WithLawyer):
    summary: str = Field(min_length=1, max_length=6000)


class SearchAnswer(BaseModel):
    summary: str = Field(min_length=1, max_length=6000)
    sources: list[WebSource] = Field(min_length=1, max_length=5)
    suggestionsHtml: str = Field(min_length=1)


class GeneratedQuestions(BaseModel):
    questions: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=120)]] = Field(min_length=2, max_length=2)
