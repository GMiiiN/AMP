/**
 * 도움받을 곳 카드(변호사 찾기)의 값과 규칙.
 * 지역·분야 코드는 대한변호사협회 '나의 변호사' 검색 주소에 쓰는 값이다(2026-12-05 검색 화면에서 확인).
 * 앱은 변호사 목록을 가져오거나 저장하지 않고, 고른 지역·분야로 '나의 변호사' 검색 결과를 열기만 한다.
 */
import type { Category, LawyerGuide } from "./model";

/** 화면 순서 그대로. [코드, 이름] */
export const REGIONS: [string, string][] = [
  ["L01", "서울"], ["L02", "경기"], ["L03", "인천"], ["L04", "강원"],
  ["L07", "대전"], ["L08", "세종"], ["L05", "충북"], ["L06", "충남"],
  ["L15", "부산"], ["L11", "대구"], ["L12", "울산"], ["L14", "경남"],
  ["L09", "경북"], ["L10", "전북"], ["L18", "전남·광주"], ["L17", "제주"],
];
/** AI가 고를 수 있는 17개 분야와 "전체 분야"(코드 없음). 서버 schemas.py 의 LAWYER_FIELDS 와 같은 목록이다. */
export const FIELDS: [string, string][] = [
  ["C0108", "임대차"], ["C0102", "부동산"], ["C0111", "채권추심"],
  ["C0107", "교통사고"], ["C0106", "손해배상"], ["C0105", "의료"],
  ["C0301", "형사 일반"], ["C0302", "성폭력"], ["C0303", "학교폭력"],
  ["C0403", "이혼"], ["C0402", "상속"], ["C0401", "가사 일반"],
  ["C07", "노동"], ["C0702", "산재"], ["C0602", "개인 파산·회생"],
  ["C0101", "민사 일반"], ["C0501", "행정 일반"], ["", "전체 분야"],
];
/** AI가 분야를 고르지 못했을 때 쓰는 상담 분야별 기본 분야. 빈 값은 전체 분야(지역만으로 찾기). */
export const DEFAULT_FIELD: Record<Category, string> = {
  중고사기: "C0301", 보이스피싱: "C0301", 폭행: "C0301", 명예훼손: "C0301",
  전세사기: "C0108", 소음공해: "C0106", 교통사고: "C0107", 임금체불: "C07",
  상속: "C0402", 기타: "",
};
/** phones: [버튼 글자, 걸 번호(숫자만)] */
export type Agency = { name: string; phones: [string, string][]; url: string };
/** 모든 상담에 한 번 보여 주는 기관 */
export const AID: Agency = { name: "대한법률구조공단", phones: [["전화 132", "132"]], url: "https://www.klac.or.kr/" };
export const AGENCY: Partial<Record<Category, Agency>> = {
  중고사기: { name: "경찰청 사이버범죄 신고시스템", phones: [["전화 182", "182"]], url: "https://ecrm.police.go.kr" },
  전세사기: { name: "HUG 전세피해지원센터", phones: [], url: "https://www.khug.or.kr/jeonse" },
  소음공해: { name: "층간소음 이웃사이센터", phones: [["전화 1661-2642", "16612642"]], url: "https://floor.noiseinfo.or.kr" },
  교통사고: { name: "과실비율 정보포털", phones: [], url: "https://accident.knia.or.kr" },
  보이스피싱: { name: "전기통신금융사기 통합대응단", phones: [["전화 1394", "1394"], ["긴급 112", "112"]], url: "https://www.counterscam112.go.kr" },
  폭행: { name: "범죄피해자지원센터", phones: [["전화 1577-1295", "15771295"], ["긴급 112", "112"]], url: "https://www.kcva.or.kr" },
  임금체불: { name: "고용노동부", phones: [["전화 1350", "1350"]], url: "https://labor.moel.go.kr" },
  // 기획서의 http 주소는 연결이 끊겨 https 로 쓴다(openWebSource 도 https 만 연다).
  명예훼손: { name: "방송미디어통신심의위원회", phones: [["전화 1377", "1377"]], url: "https://remedy.kocsc.or.kr/ddmsIndex.do" },
};
export const LAWYER_NOTICE =
  "선택한 지역과 분야로 대한변호사협회 '나의 변호사' 검색 결과를 엽니다. 이 앱은 특정 변호사를 추천하거나 알선하지 않으며, 변호사나 이용자에게 대가를 받지 않습니다. 상담과 선임은 변호사와 직접 결정하세요.";

const nameOf = (list: [string, string][], code: string) => list.find(([c]) => c === code)?.[1];
/** 분야 이름. 빈 코드는 "전체 분야". */
export const fieldName = (code: string) => nameOf(FIELDS, code);
export const regionName = (code?: string) => (code ? nameOf(REGIONS, code) : undefined);
const isField = (code: unknown): code is string =>
  typeof code === "string" && code !== "" && FIELDS.some(([c]) => c === code);

/** 서버 응답의 lawyer 값. 형식이 틀려도 오류를 내지 않고 틀린 값만 버린다(결과 전체는 살린다). */
export function parseLawyer(value: unknown): LawyerGuide | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
  const list = (x: unknown) =>
    Array.isArray(x) ? x.map(text).filter((t): t is string => Boolean(t)).slice(0, 3) : [];
  const field = isField(v.field) ? v.field : undefined;
  const reason = field ? text(v.reason) : undefined;
  const questions = list(v.questions);
  const documents = list(v.documents);
  if (!field && !questions.length && !documents.length) return undefined;
  return { field, reason, questions, documents };
}

/**
 * 카드에 보일 내용. 분야는 사용자가 바꾼 값 → AI가 고른 값(17개 안일 때만) → 상담 분야의 기본값 순으로 정한다.
 * AI가 고른 이유는 지금 분야가 AI가 고른 분야일 때만 보인다.
 */
export function helpView(category: Category | "", lawyer?: LawyerGuide, picked?: string) {
  const aiField = isField(lawyer?.field) ? lawyer.field : undefined;
  const field = picked ?? aiField ?? (category ? DEFAULT_FIELD[category] : "");
  const agency = category ? AGENCY[category] : undefined;
  return {
    field,
    aiField,
    reason: aiField && field === aiField ? lawyer?.reason : undefined,
    questions: lawyer?.questions.slice(0, 3) ?? [],
    documents: lawyer?.documents.slice(0, 3) ?? [],
    agencies: agency ? [agency, AID] : [AID],
  };
}

/** '나의 변호사' 검색 주소. 분야 코드 앞 세 글자가 category1, 코드 전체가 category2(세 글자 코드면 생략). */
export function klawUrl(region: string | undefined, field: string) {
  const params: string[] = [];
  if (region) params.push(`location1=${region}`);
  if (field) {
    params.push(`category1=${field.slice(0, 3)}`);
    if (field.length > 3) params.push(`category2=${field}`);
  }
  return `https://www.klaw.or.kr/search${params.length ? `?${params.join("&")}` : ""}`;
}

type AlertFn = (title: string, message?: string) => void;
/** 전화 앱을 연다(사용자가 한 번 더 눌러야 걸린다). 열지 못하면 번호를 알려 준다. */
export function callAgency(number: string, label: string, alert: AlertFn, openURL: (url: string) => Promise<unknown>) {
  const shown = label.replace(/^\S+\s/, "");
  // 끝자리를 읽은 소리에 받침이 있으면(0 십·백·천, 3 삼, 6 육) "으로", 없거나 ㄹ이면 "로"
  const particle = /[036]$/.test(number) ? "으로" : "로";
  void openURL(`tel:${number}`).catch(() => alert("전화를 걸 수 없어요", `${shown}${particle} 직접 전화해 주세요.`));
}
