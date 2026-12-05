"""요청·응답 형식 정의 (구 models.py)."""
import re
import unicodedata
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

# 이유·질문·자료에서 버리는 문장. 프롬프트가 이 항목들에 아래 낱말을 쓰지 말라고 하므로, 들어간 항목은 모두 버린다
# ('김 변호사', '담당 변호인 홍길동', 'OO 법률사무소'처럼 이름을 붙이는 우회를 막는다). '관리사무소'는 막지 않는다.
# 띄어 쓴 '로 펌'은 '펌프'('배수로 펌프', '관리사무소로 펌프실')만 막지 않는다.
_LAWYER_WORDS = re.compile(r'변호[사인]|법률\s*사무[소실]|법무\s*법인|로펌|로\s+펌(?!프)')
# 이메일 주소도 연락처로 보고 버린다.
_EMAIL = re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')
# 광고성 표현. '최고'·'우수'는 광고 꼴만 막고 '최고장'·'채권최고액'·'최고 형량'·'우수관' 같은 말은 허용한다.
_BANNED = re.compile(
    r'추천|최고의|최고\s*(?:예요|에요|입니다|이다|다\b|로\s*꼽|수준|실력|전문)|업계\s*최고'
    r'|우수한|우수\s*전문'
)

# ---- 전화번호: 숫자 덩어리 단위로 판단한다 ----
# 판단용 사본은 NFKC(전각 숫자·기호를 반각으로, 분해된 한글을 합침)로 바꾸고, 여러 대시를 하이픈으로,
# 여러 가운뎃점(·, •, ‧, ・, ㆍ, ∙, ⋅)을 '·' 하나로 모은다. 가운뎃점은 나열 구분자로도 쓰이므로 판단할 때까지 남겨 둔다.
_SEPARATORS = str.maketrans({**{c: '-' for c in '\u2010\u2011\u2012\u2013\u2014\u2015\u2212\ufe63\uff0d'},
                             **{c: '·' for c in '\u2022\u2027\u30fb\uff65\u318d\u119e\u2219\u22c5'}})
# 숫자 덩어리: 숫자와 그 사이의 구분자(하이픈·점·가운뎃점·슬래시·공백·괄호·쌍점)로 이어진 부분. 앞의 '+'·'('도 함께 잡는다.
_SPAN = re.compile(r'(?:\+\s*)?\(?\d(?:[\s\-/.·():]*\d)*')
# 완전한 날짜(2024.01.01, 2024-1-1, 2024. 1. 1.)와 날짜+시각·시각 범위(괄호 가능), 날짜 범위, 시각과 시각 범위
# (15:00-18:00). 덩어리 전체가 이 모양일 때만 날짜로 본다(앞뒤가 숫자로 이어지면 날짜가 아니다).
_DATE = r'(?:19|20)\d{2}\s*[./-]\s*(?:0?[1-9]|1[0-2])\s*[./-]\s*(?:0?[1-9]|[12]\d|3[01])\.?'
_TIMES = r'\d{1,2}:\d{2}(?::\d{2})?(?:\s*-\s*\d{1,2}:\d{2}(?::\d{2})?)?'
# 숫자 덩어리는 숫자에서 끝나 괄호 시각의 닫는 괄호가 들어오지 않으므로 닫는 괄호는 있어도 없어도 된다.
_STAMP = rf'{_DATE}(?:\s+{_TIMES}|\s*\({_TIMES}\)?)?'
_FULL_DATE = re.compile(rf'{_STAMP}(?:(?:\s*-\s*|\s+){_STAMP})?|{_TIMES}')
# 금액: 덩어리가 숫자 하나(앞에 날짜가 있어도 됨)이고 바로 뒤에 단위 낱말이 붙을 때. 0으로 시작하는 숫자는 금액이 아니다
# (01012345678 원만 합의). 범위(1500-2000)는 '만·천·억 원'이 붙을 때만 금액으로 본다(1588-1234원은 번호).
_AMOUNT = re.compile(rf'(?:{_STAMP}\s+)?([1-9]\d*)|([1-9]\d*[-/]\d+)')
# 단위는 숫자에 바로 붙을 때만 인정한다('15881234 원만 합의'의 '원'은 단위가 아니다). '만·천·억'과 '원' 사이 공백만 허용한다.
_UNIT = re.compile(r'(?:[만천억]\s*)?원|명')
_BIG_UNIT = re.compile(r'[만천억]\s*원')
_LIST_UNIT = re.compile(r'[만천억]\s*원|[년조]')
# 단위 뒤 어절의 나머지(이어지는 한글 전체)가 조사·어미로만 이루어질 때만 단위로 본다('원인가요'·'원이라면'·'원까지는'·
# '원어치'·'원치'·'원선'·'명한테'). 그 밖의 낱말이 되면 단위가 아니다('원격'·'원스톱'·'원만한'·'원하시면'·'명예'·'명도소송').
# '명의'는 단위로 보지 않는다(결정: '15881234명의 계좌'를 막으려고 '16000000명의 …'도 막는다).
_PARTICLES = ('에서', '에게', '한테', '으로', '으론', '부터', '까지', '짜리', '정도', '가량', '어치', '조차', '밖에', '밖엔', '마저',
              '보다', '처럼', '만큼', '이든', '라도', '이랑', '하고',
              '이', '가', '은', '는', '을', '를', '과', '와', '의', '에', '엔', '로', '론', '도', '만', '씩', '쯤', '대', '치', '선', '뿐',
              '나', '중')
# 조사 뒤에 올 수 있는 어미: 이 글자로 시작해 5글자 이하('입니다'·'인가요'·'이었나요'·'였는데'·'일까요').
_ENDING_START = '이입인일였'
_ENDING_MAX = 5


def _is_ending(rest: str) -> bool:
    """rest 가 조사를 0개 이상 이어 붙인 뒤 어미(없어도 됨)로 끝나는지 본다. 정규식 반복은 겹치는 조사('이나'와 '이'+'나')
    때문에 지수 시간으로 역추적할 수 있어, 도달 가능한 자리만 앞에서부터 표시한다(글자 수 × 조사 수의 선형 시간)."""
    reachable = [False] * (len(rest) + 1)
    reachable[0] = True
    for i in range(len(rest) + 1):
        if not reachable[i]:
            continue
        if i == len(rest) or (rest[i] in _ENDING_START and len(rest) - i <= _ENDING_MAX):
            return True
        for particle in _PARTICLES:
            if rest.startswith(particle, i):
                reachable[i + len(particle)] = True
    return False


# 0 앞자리 번호: 숫자 묶음이 시작하는 자리부터 구분자를 지우고 이어 붙인 숫자열이 이 모양으로 시작하면 번호로 본다
# (유효한 0 앞자리 + 자릿수: 02 9자리, 지역·휴대폰·060·070·080 10자리, 050X 11자리 이상).
_ZERO_PHONE = re.compile(r'0(?:2\d{7}|[3-6][1-5]\d{7}|1[016-9]\d{7}|50\d{8}|[678]0\d{7})')
# 15·16·18 대표번호: 8자리 한 묶음, 또는 4자리 묶음 바로 뒤의 4자리 묶음. 19xx 는 연도 범위(1998-2003)와 겹쳐 넣지 않는다.
_REP_EIGHT = re.compile(r'1[568]\d{6}')
_REP_FOUR = re.compile(r'1[568]\d{2}')
# 가운뎃점 나열(1500·1600만 원, 제1588·1589조, 1592·1597년): 항목마다 0으로 시작하지 않는 숫자이고 커지는 차례이며, 나열 뒤에
# '만·천·억 원'이나 '년'·'조'가 붙을 때. '원'·'명'만으로는 나열로 보지 않는다(1588·1234원은 번호). 1588·1234처럼 작아지면 나열이 아니다.
_LIST_NUMBER = re.compile(r'[1-9]\d*')
# 연락 문맥: 숫자 덩어리 바로 앞(공백·쌍점·'번호'·'은/는'만 사이에 옴)에 연락 낱말이 있으면, 번호 모양 덩어리는 단위·나열 예외 없이
# 막는다. '문의(처)'만 앞에 경계(공백·문장 시작·구두점)나 '상담·전화·고객·예약'을 요구하고('합의문의·판결문의·조문의·질문의
# 15000000원'의 '문의'는 연락 낱말이 아니다), '전화·연락처·센터·번호'는 낱말 안에서도 찾는다('유선전화', '긴급연락처').
_CONTACT_BEFORE = re.compile(r'(?:대표\s*전화|상담\s*전화|전화|(?<!\w)(?:(?:상담|전화|고객|예약)\s*)?문의처?|연락처?|콜\s*센터'
                             r'|고객\s*센터|대표\s*번호|상담\s*번호|센터|번호)(?:\s*번호)?\s*(?:[은는:])?\s*$')


def _unit_follows(unit: re.Pattern, after: str) -> bool:
    match = unit.match(after)
    if not match:
        return False
    rest = re.match(r'[가-힣]*', after[match.end():]).group()
    if match.group().endswith('명') and rest.startswith('의'):
        return False
    return _is_ending(rest)


def _is_amount(span: str, after: str) -> bool:
    match = _AMOUNT.fullmatch(span)
    return bool(match and _unit_follows(_UNIT if match.group(1) else _BIG_UNIT, after))


def _digit_groups(span: str) -> list[str]:
    groups = re.findall(r'\d+', span)
    if span.startswith('+') and groups[0].startswith('82'):  # +82 는 0 으로 바꾼다
        rest = groups[0][2:]
        groups[0] = rest if rest.startswith('0') else '0' + rest
    return groups


def _is_phone(groups: list[str]) -> bool:
    for i, group in enumerate(groups):
        if _ZERO_PHONE.match(''.join(groups[i:])) or _REP_EIGHT.fullmatch(group):
            return True
        if _REP_FOUR.fullmatch(group) and len(groups) > i + 1 and len(groups[i + 1]) == 4:
            return True
    return False


def _list_items(span: str) -> list[str]:
    items = [item.strip() for item in span.split('·')]
    return items if len(items) >= 2 else []


def _is_number_list(span: str, after: str) -> bool:
    """가운뎃점으로 나뉜 항목이 모두 0으로 시작하지 않는 숫자이고 커지는 차례이며 뒤에 나열 단위가 붙으면 나열로 본다."""
    items = _list_items(span)
    return (bool(items) and all(_LIST_NUMBER.fullmatch(item) for item in items)
            and all(int(a) < int(b) for a, b in zip(items, items[1:])) and _unit_follows(_LIST_UNIT, after))


def _has_phone(copy: str) -> bool:
    for match in _SPAN.finditer(copy):
        span, after = match.group(), copy[match.end():]
        dotted = span.replace('·', '.')  # 나열이 아니면 가운뎃점은 점과 같은 구분자다(2024·01·01, 010·1234·5678)
        items = _list_items(span)
        if _FULL_DATE.fullmatch(dotted) or (items and all(_FULL_DATE.fullmatch(item) for item in items)):
            continue
        phone = _is_phone(_digit_groups(dotted))
        if phone and _CONTACT_BEFORE.search(copy[:match.start()]):  # 연락 문맥은 단위·나열 예외보다 먼저 본다
            return True
        if _is_number_list(span, after) or _is_amount(dotted, after):
            continue
        if phone:
            return True
    return False


def _clean(value, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = ' '.join(value.split())
    copy = unicodedata.normalize('NFKC', text).translate(_SEPARATORS)  # 낱말·번호 판단은 이 사본으로 한다
    if (not text or len(text) > limit or _LAWYER_WORDS.search(copy) or _BANNED.search(copy)
            or _EMAIL.search(copy.replace('·', '.'))
            or _has_phone(copy)):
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
