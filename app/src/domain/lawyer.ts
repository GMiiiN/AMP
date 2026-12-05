/**
 * 도움받을 곳 카드의 값과 규칙.
 * 기관 이름·소개·번호·주소는 각 기관 공식 도메인에서 확인한 값이다(2026-12-05). 소개는 조사한 문구 그대로 쓴다.
 * 기관 이름·번호는 AI가 쓰지 않고 이 목록에서만 보여 준다.
 */
import type { Category, LawyerGuide } from "./model";

/** phone: 화면에 보일 대표 전화(전화를 걸 때는 숫자만 쓴다) */
export type Agency = { name: string; desc: string; phone: string; url: string };

/** 모든 상담에 보여 주는 기관 */
export const COMMON_AGENCIES: Agency[] = [
  { name: "대한법률구조공단", desc: "법률상담(전화·방문·사이버)과 소득 기준에 맞는 사람에게 소송 지원", phone: "132", url: "https://www.klac.or.kr" },
  { name: "정부민원안내콜센터", desc: "국민권익위원회가 운영하는 정부 민원 안내, 무료·24시간", phone: "110", url: "https://www.110.go.kr" },
];

/** 상담 분야별 기관. 이 목록 뒤에 COMMON_AGENCIES 가 붙는다. */
export const CATEGORY_AGENCIES: Record<Category, Agency[]> = {
  중고사기: [{ name: "경찰청 사이버범죄 신고시스템", desc: "인터넷 사기 등 사이버범죄 상담·신고, 24시간", phone: "182", url: "https://ecrm.police.go.kr" }],
  전세사기: [
    { name: "HUG 전세피해 및 예방지원센터", desc: "전세 피해 상담과 법률·심리 지원 연계", phone: "1533-8119", url: "https://www.khug.or.kr/jeonse/index.jsp" },
    { name: "주택임대차분쟁조정위원회", desc: "임대인·임차인 사이 분쟁 조정 (전화는 대한법률구조공단 132로 안내)", phone: "132", url: "https://www.hldcc.or.kr" },
  ],
  소음공해: [
    { name: "층간소음 이웃사이센터", desc: "한국환경공단 운영, 층간소음 전화·방문 상담과 소음 측정 (평일 9~18시)", phone: "1661-2642", url: "https://floor.noiseinfo.or.kr" },
    { name: "중앙환경분쟁조정피해구제위원회", desc: "환경부, 소음 등 환경 분쟁 조정 (조정 수수료 있음)", phone: "1555-4582", url: "https://www.ehtis.or.kr" },
  ],
  교통사고: [
    { name: "경찰 신고", desc: "교통사고 신고", phone: "112", url: "https://www.police.go.kr" },
    { name: "자동차손해배상진흥원", desc: "뺑소니·무보험 사고 등 자동차사고 피해 지원 안내", phone: "1544-0049", url: "https://www.tacss.or.kr" },
    { name: "손해보험협회 과실비율 정보포털", desc: "사고 과실비율 정보 제공·상담 (심의 신청은 보험사가 함)", phone: "02-3702-8500", url: "https://accident.knia.or.kr" },
  ],
  보이스피싱: [
    { name: "경찰 신고", desc: "보이스피싱 피해 신고", phone: "112", url: "https://www.police.go.kr" },
    { name: "금융감독원", desc: "피싱 피해 문의·상담, 지급정지 안내", phone: "1332", url: "https://www.fss.or.kr" },
  ],
  폭행: [
    { name: "경찰 신고", desc: "긴급 신고, 24시간", phone: "112", url: "https://www.police.go.kr" },
    { name: "범죄피해자지원센터", desc: "전국범죄피해자지원연합회, 범죄 피해자 경제·심리·법률 지원 안내", phone: "1577-1295", url: "https://www.kcva.or.kr" },
    { name: "스마일센터", desc: "법무부, 범죄 피해 트라우마 치료·상담", phone: "1551-1275", url: "https://www.resmile.or.kr" },
  ],
  임금체불: [
    { name: "고용노동부 고객상담센터", desc: "임금체불 상담·진정 안내 (평일 9~18시)", phone: "1350", url: "https://www.moel.go.kr" },
    { name: "대한법률구조공단", desc: "최종 3개월 평균임금 400만 원 미만 근로자에게 무료 체불임금 소송 지원", phone: "132", url: "https://www.klac.or.kr" },
    { name: "근로복지공단", desc: "임금을 못 받았을 때 국가가 대신 주는 대지급금 문의", phone: "1588-0075", url: "https://www.comwel.or.kr" },
  ],
  명예훼손: [
    { name: "경찰청 사이버범죄 신고시스템", desc: "사이버범죄 상담·신고, 24시간", phone: "182", url: "https://ecrm.police.go.kr" },
    { name: "방송미디어통신심의위원회", desc: "온라인 명예훼손 분쟁조정 (구 방송통신심의위원회)", phone: "1377", url: "https://www.kocsc.or.kr" },
    { name: "언론중재위원회", desc: "언론 보도로 인한 피해 상담과 조정·중재", phone: "02-397-3000", url: "https://www.pac.or.kr" },
  ],
  상속: [{ name: "한국가정법률상담소", desc: "가족법 분야 법률상담 (민간 비영리 법률구조법인)", phone: "1644-7077", url: "https://www.lawhome.or.kr" }],
  기타: [],
};

/** 상담 분야의 기관 뒤에 공통 기관을 붙인다. 같은 기관이 겹치면 분야 쪽 소개를 남긴다. */
export function agenciesFor(category: Category | "") {
  const list = [...(category ? CATEGORY_AGENCIES[category] : []), ...COMMON_AGENCIES];
  return list.filter((a, i) => list.findIndex((b) => b.name === a.name) === i);
}

/** 서버 응답의 lawyer 값에서 질문·자료만 쓴다. 형식이 틀려도 오류를 내지 않고 틀린 값만 버린다(결과 전체는 살린다). */
export function parseLawyer(value: unknown): LawyerGuide | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
  const list = (x: unknown) =>
    Array.isArray(x) ? x.map(text).filter((t): t is string => Boolean(t)).slice(0, 3) : [];
  const questions = list(v.questions);
  const documents = list(v.documents);
  if (!questions.length && !documents.length) return undefined;
  return { questions, documents };
}

/** 카드에 보일 내용. AI 값이 없으면 기관만 보여 준다. */
export function helpView(category: Category | "", lawyer?: LawyerGuide) {
  return {
    questions: lawyer?.questions.slice(0, 3) ?? [],
    documents: lawyer?.documents.slice(0, 3) ?? [],
    agencies: agenciesFor(category),
  };
}

type AlertFn = (title: string, message?: string) => void;
/** 전화 앱을 연다(사용자가 한 번 더 눌러야 걸린다). 열지 못하면 번호를 알려 준다. */
export function callAgency(phone: string, alert: AlertFn, openURL: (url: string) => Promise<unknown>) {
  const number = phone.replace(/\D/g, "");
  // 끝자리를 읽은 소리에 받침이 있으면(0 십·백·천, 3 삼, 6 육) "으로", 없거나 ㄹ이면 "로"
  const particle = /[036]$/.test(number) ? "으로" : "로";
  void openURL(`tel:${number}`).catch(() => alert("전화를 걸 수 없어요", `${phone}${particle} 직접 전화해 주세요.`));
}
