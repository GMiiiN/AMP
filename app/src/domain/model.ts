export const categories = [
  {
    name: "중고사기",
    icon: "cube-outline",
    description: "거래와 물품 대금 문제",
    question: "거래 약속과 입금 내역이 남아 있나요?",
  },
  {
    name: "전세사기",
    icon: "home-outline",
    description: "보증금과 임대차 문제",
    question: "임대차 계약서를 가지고 있나요?",
  },
  {
    name: "소음공해",
    icon: "volume-high-outline",
    description: "이웃 간 소음 문제",
    question: "소음이 발생한 날짜와 시간을 기록했나요?",
  },
  {
    name: "교통사고",
    icon: "car-outline",
    description: "사고와 피해 상황",
    question: "사고 당시 사진이나 영상이 있나요?",
  },
  {
    name: "보이스피싱",
    icon: "call-outline",
    description: "의심스러운 연락과 피해",
    question: "상대방에게 돈이나 정보를 전달했나요?",
  },
  {
    name: "폭행",
    icon: "shield-outline",
    description: "신체적 피해와 다툼",
    question: "피해 상황을 확인할 자료가 있나요?",
  },
  {
    name: "임금체불",
    icon: "wallet-outline",
    description: "급여와 퇴직금 문제",
    question: "약속한 급여와 지급일을 확인할 수 있나요?",
  },
  {
    name: "명예훼손",
    icon: "chatbox-outline",
    description: "말과 글로 인한 피해",
    question: "문제가 된 게시물이나 발언 기록이 있나요?",
  },
  {
    name: "상속",
    icon: "people-outline",
    description: "가족과 재산 문제",
    question: "가족관계와 재산 정보를 확인했나요?",
  },
  {
    name: "기타",
    icon: "ellipsis-horizontal",
    description: "분류하기 어려운 고민",
    question: "상황을 확인할 수 있는 자료가 있나요?",
  },
] as const;
export type Category = (typeof categories)[number]["name"];
export type Evidence = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
};
export type Precedent = {
  id: string;
  title: string;
  caseNumber: string;
  court: string;
  judgmentDate: string;
  summary: string;
  sourceUrl: string;
  /** rag 모드에서 AI 답변이 근거로 인용한 판례 */
  cited?: boolean;
};
/** 판결일은 법령정보 API의 선고일자(yyyymmdd)로 저장한다. 화면에는 2020.11.13 형식으로 보여 준다. */
export function formatJudgmentDate(value: string) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : value;
}
/** 기타 분야 웹 검색(Google Search grounding)이 참고한 웹 문서 */
export type WebSource = { title: string; url: string };
export type ConsultationResult = {
  mode: "demo" | "retrieval" | "rag";
  summary: string;
  precedents: Precedent[];
  notice: string;
  /** 판례 검색 방식. 임베딩을 못 쓰면 서버가 키워드(TF-IDF) 검색으로 대신한다. */
  searchMethod?: "embedding" | "tfidf";
  /** 기타 분야를 웹 검색으로 답했을 때의 출처 */
  sources?: WebSource[];
  /** 웹 검색 답변과 함께 보여 줘야 하는 Google Search Suggestions HTML */
  searchSuggestionsHtml?: string | null;
  /** 사건 기록에 저장하면서 웹 출처·Search Suggestions 를 뺐음 */
  webSourcesOmitted?: boolean;
  /** 도움받을 곳 카드에 쓰는 AI 작성 내용. AI 답변이 없으면 없고, 앱이 상담 분야의 기본값을 쓴다. */
  lawyer?: LawyerGuide;
};
/** AI가 고른 '나의 변호사' 분야(코드)와 그 이유, 변호사에게 물어볼 질문, 챙겨 갈 자료. */
export type LawyerGuide = {
  field?: string;
  reason?: string;
  questions: string[];
  documents: string[];
};
/** 사건 기록에는 웹 검색 답변 텍스트만 남기고 웹 출처와 Search Suggestions 는 저장하지 않는다. */
export function resultForCase(result?: ConsultationResult): ConsultationResult | undefined {
  if (!result) return undefined;
  const web = Boolean(result.sources?.length || result.searchSuggestionsHtml || result.webSourcesOmitted);
  const kept: ConsultationResult = { ...result };
  delete kept.sources;
  delete kept.searchSuggestionsHtml;
  if (web) kept.webSourcesOmitted = true;
  return kept;
}
/**
 * 기기에 저장하는 형태. 진행 중 상담(draft)과 사건 기록 모두 웹 출처와 Search Suggestions 를 빼고 답변 텍스트만 남긴다.
 * 불러올 때도 한 번 적용해, 예전에 출처와 함께 저장된 사건 기록을 정리한다.
 */
export function dataForStorage(data: AppData): AppData {
  return {
    ...data,
    draft: { ...withoutBeforeEdit(data.draft), result: resultForCase(data.draft.result) },
    cases: data.cases.map((c) => (c.result ? { ...c, result: resultForCase(c.result) } : c)),
  };
}
/** 저장된 기록이 웹 검색 답변이었는지. 예전에 sources 와 함께 저장된 기록도 포함한다. */
export function wasWebSearchAnswer(result?: ConsultationResult) {
  return Boolean(result && (result.webSourcesOmitted || result.sources?.length || result.searchSuggestionsHtml));
}
export type QuestionMode = "generated" | "template";
export type Draft = {
  result?: ConsultationResult;
  caseId?: string;
  category: Category | "";
  date: string;
  amount: string;
  description: string;
  answers: string[];
  /** 추가 질문 화면에서 받은 질문 3개. 상황을 고치면 지우고 다시 받는다. */
  questions?: string[];
  questionMode?: QuestionMode;
  evidence: Evidence[];
  checks: boolean[];
  /** 상황을 고치기 시작하기 전의 내용. 고친 내용으로 받은 새 질문·결과를 보기 전까지는 원래대로 되돌리면 이때의 질문·답·결과를 되살린다. 새 질문·결과를 보거나 새 답을 고르면 지운다(저장하면 초안째 비운다). */
  beforeEdit?: Omit<Draft, "beforeEdit">;
};
/** 질문과 결과를 요청하는 내용. 요청한 뒤 이 값이 바뀌었으면 늦게 온 응답은 쓰지 않는다. */
export const contentKey = (d: Draft) =>
  JSON.stringify([
    d.category,
    d.date,
    d.amount,
    d.description,
    Array.from(d.answers, (answer, i) => [d.questions?.[i], answer?.trim() ? answer : "건너뜀"]),
  ]);
const situationKey = (d: Draft) =>
  JSON.stringify([d.category, d.date, d.amount, d.description]);
/**
 * 상황을 고친다. 고치기 시작하기 전과 내용이 달라지면 그 내용으로 받은 추가 질문·답·결과를 비운다.
 * 고치다가 원래 내용으로 되돌리면 비웠던 질문·답·결과를 되살린다. 첨부 변경은 해당 없음.
 */
export function editDraft(draft: Draft, change: Partial<Draft>): Draft {
  const { beforeEdit, ...current } = draft;
  const base = beforeEdit ?? current;
  const next = { ...current, ...change };
  // 상황이 그대로인 변경(첨부, 같은 값 다시 넣기)은 아무것도 비우지 않는다.
  if (situationKey(next) === situationKey(current)) return { ...draft, ...change };
  if (situationKey(next) === situationKey(base))
    return beforeEdit
      ? {
          ...next,
          questions: base.questions,
          questionMode: base.questionMode,
          answers: base.answers,
          result: base.result,
        }
      : next;
  return {
    ...next,
    questions: undefined,
    questionMode: undefined,
    answers: [],
    result: undefined,
    beforeEdit: base,
  };
}
/** 진행 중 상담에서 편집 전 내용(beforeEdit)을 뺀다. 기기 저장과 사건 기록에는 남기지 않는다. */
export function withoutBeforeEdit(draft: Draft): Draft {
  const { beforeEdit, ...rest } = draft;
  void beforeEdit;
  return rest;
}
export type CaseRecord = Draft & {
  id: string;
  title: string;
  memo: string;
  deadline: string;
  status: "진행 중" | "완료";
  createdAt: string;
  updatedAt: string;
  history: { at: string; label: string }[];
};
export type Profile = { name: string; email: string };
export type AppData = {
  version: 1;
  profile: Profile | null;
  draft: Draft;
  cases: CaseRecord[];
  /** 변호사 찾기에서 고른 지역 코드. 다음 상담에도 쓰고, 사건 기록에는 넣지 않는다. */
  region?: string;
};
export const todoLabels = [
  "날짜와 사실관계 정리하기",
  "관련 대화와 자료 목록 만들기",
  "전문 상담에서 확인할 질문 준비하기",
];
export const emptyDraft = (): Draft => ({
  category: "",
  date: "",
  amount: "",
  description: "",
  answers: [],
  evidence: [],
  checks: [false, false, false],
});
export const initialData = (): AppData => ({
  version: 1,
  profile: null,
  draft: emptyDraft(),
  cases: [],
});
export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function validDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return (
    date.getFullYear() === y &&
    date.getMonth() === m - 1 &&
    date.getDate() === d
  );
}
export function validateDraft(d: Draft) {
  if (!categories.some((c) => c.name === d.category))
    return "상담 분야를 선택해 주세요.";
  if (!validDate(d.date) || d.date > localDate())
    return "발생일을 오늘 이전의 실제 날짜로 입력해 주세요. (YYYY-MM-DD)";
  if (d.amount && (!/^\d+$/.test(d.amount) || Number(d.amount) > 999999999999))
    return "금액은 0 이상 999,999,999,999원 이하의 정수로 입력해 주세요.";
  if (!d.description.trim() || d.description.length > 1000)
    return "상황을 1~1,000자로 입력해 주세요.";
  return "";
}
export function questions(category: string) {
  return [
    categories.find((c) => c.name === category)?.question ||
      "확인할 자료가 있나요?",
    "상대방에게 상황을 알리거나 대화를 시도했나요?",
    "지금 가장 먼저 정리하고 싶은 것은 무엇인가요?",
  ];
}
/** 답변과 짝지을 질문. 받은 질문이 없으면(예전 기록 등) 분야별 고정 질문. */
export function draftQuestions(d: Pick<Draft, "category" | "questions">) {
  return d.questions?.length === 3 ? d.questions : questions(d.category);
}
export function makeCase(
  draft: Draft,
  options: {
    title: string;
    memo: string;
    deadline: string;
    keepResult: boolean;
    keepEvidence: boolean;
    keepTodos: boolean;
  },
  previous?: CaseRecord,
): CaseRecord {
  const now = new Date().toISOString();
  return {
    ...withoutBeforeEdit(draft),
    caseId: undefined,
    id:
      previous?.id ||
      `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    title: options.title.trim(),
    memo: options.memo,
    deadline: options.deadline,
    status: previous?.status || "진행 중",
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    result: options.keepResult ? resultForCase(draft.result) : undefined,
    description: options.keepResult ? draft.description : "",
    answers: options.keepResult ? [...draft.answers] : [],
    questions:
      options.keepResult && draft.questions ? [...draft.questions] : undefined,
    questionMode: options.keepResult ? draft.questionMode : undefined,
    evidence: options.keepEvidence ? [...draft.evidence] : [],
    checks: options.keepTodos ? [...draft.checks] : [false, false, false],
    history: [
      ...(previous?.history || []),
      { at: now, label: previous ? "상담 내용 갱신" : "사건 저장" },
    ],
  };
}
export function validateAccount(
  name: string,
  email: string,
  password: string,
  repeat: string,
  consents: boolean[],
) {
  if (!name.trim()) return "이름을 입력해 주세요.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
    return "이메일 형식을 확인해 주세요.";
  if (password.length < 8) return "비밀번호는 8자 이상 입력해 주세요.";
  if (password !== repeat) return "비밀번호가 서로 일치하지 않습니다.";
  if (!consents.every(Boolean)) return "필수 약관에 모두 동의해 주세요.";
  return "";
}
