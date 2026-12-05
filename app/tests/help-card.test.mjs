import test from "node:test";
import assert from "node:assert/strict";
import { React, act, blank, elements, loader, mount, text } from "./load-tsx.mjs";

const { createElement } = React;

// ---------- 가짜 앱 상태 ----------
const Store = React.createContext(null);
let store;
function Provider({ initial, children }) {
  const [data, update] = React.useState(initial);
  store = { data, update };
  return createElement(Store.Provider, { value: store }, children);
}
const appProvider = { useApp: () => React.useContext(Store) };
const draft = (change = {}) => ({
  category: "전세사기",
  date: "2026-11-01",
  amount: "",
  description: "보증금을 돌려받지 못했어요",
  answers: ["네", "건너뜀", "건너뜀"],
  evidence: [],
  checks: [false, false, false],
  ...change,
});
const appData = (change = {}) => ({ version: 1, profile: null, cases: [], draft: draft(change) });
const AI = { questions: ["보증금은 언제 받나요?"], documents: ["임대차계약서"] };

/** 컴포넌트를 함수로 불러 돌려준 요소를 shown 에 둔다(훅은 Probe 안에서 돈다). */
let shown;
function Probe({ render }) {
  shown = render();
  return null;
}
const find = (predicate) => [...elements(shown)].filter(predicate);
const byName = (name) => find((e) => e.type?.name === name);

// ---------- 결과 화면: 옛 결과의 질문·자료를 넘기지 않기 ----------
let pending = [];
function HelpCardStub() {
  return null;
}
const screens = loader({
  "../components/HelpCard": { HelpCard: HelpCardStub },
  "../components/ui": blank(),
  "../components/SimilarPrecedent": blank(),
  "../components/WebSources": blank(),
  "../components/SearchSuggestions": blank(),
  "../state/AppProvider": appProvider,
  "expo-router": { router: { push() {}, back() {}, dismissAll() {}, replace() {} }, useIsFocused: () => true },
  "../services/consultation": {
    usesApi: true,
    errorMessage: (e, fallback) => e?.message || fallback,
    consultationService: {
      getQuestions: () => new Promise(() => {}),
      getResult: (d) => new Promise((ok, fail) => pending.push({ d, ok, fail })),
    },
  },
})("screens/Consultation.tsx");
const card = () => find((e) => e.type === HelpCardStub)[0];

test("결과 화면: 내용을 고친 뒤 재요청이 실패하면 카드에 옛 질문·자료를 넘기지 않는다", async () => {
  pending = [];
  const root = await mount(
    createElement(Provider, { initial: appData() }, createElement(Probe, { render: () => screens.Result({}) })),
  );
  // 불러오는 중에는 카드를 숨긴다.
  assert.equal(pending.length, 1);
  assert.equal(card(), undefined);
  await act(async () =>
    pending[0].ok({ mode: "rag", summary: "요약", precedents: [], notice: "", lawyer: AI }),
  );
  const first = card();
  assert.deepEqual(first.props.lawyer, AI);
  assert.equal(first.props.category, "전세사기");

  // 내용을 고치면(상황 입력 화면이 결과를 비운다) 새로 요청하고, 그동안 카드를 숨긴다.
  await act(async () =>
    store.update((a) => ({ ...a, draft: { ...a.draft, description: "집이 경매로 넘어갔어요", result: undefined } })),
  );
  assert.equal(pending.length, 2);
  assert.equal(card(), undefined);

  // 재요청이 실패하면 카드는 기관만 보이고, 옛 결과의 lawyer 는 넘기지 않는다.
  await act(async () => pending[1].fail(new Error("서버에 연결하지 못했어요.")));
  const failed = card();
  assert.ok(failed, "오류 때도 카드는 보인다");
  assert.equal(failed.props.lawyer, undefined);
  assert.match(text(shown), /서버에 연결하지 못했어요/);

  // 다시 시도하는 동안에도 카드를 숨긴다.
  const retry = find((e) => e.props.label === "불러오기 재시도")[0];
  await act(async () => retry.props.onPress());
  assert.equal(pending.length, 3);
  assert.equal(card(), undefined);
  await act(async () => root.unmount());
});

// ---------- 카드 동작 ----------
let alerts, opened;
const reactNative = new Proxy(
  {
    Alert: { alert: (...a) => alerts.push(a) },
    Linking: { openURL: async (url) => opened.push(url) },
  },
  { get: (parts, name) => (name in parts ? parts[name] : name === "__esModule" || (parts[name] = () => null)) },
);
const { HelpCard } = loader({
  "react-native": reactNative,
  "./ui": blank(),
})("components/HelpCard.tsx");

async function renderCard(props) {
  alerts = [];
  opened = [];
  return mount(createElement(Probe, { render: () => HelpCard(props) }));
}
const buttons = () => find((e) => e.props.label && e.props.secondary);
const button = (accessibilityLabel) => buttons().find((e) => e.props.accessibilityLabel === accessibilityLabel);

test("카드: 상담 분야의 기관과 공통 기관을 이름·소개·전화·홈페이지로 보여 준다", async () => {
  const root = await renderCard({ category: "전세사기", lawyer: AI });
  assert.match(text(shown), /이런 곳에서 도움받을 수 있어요/);
  assert.match(text(shown), /HUG 전세피해 및 예방지원센터/);
  assert.match(text(shown), /전세 피해 상담과 법률·심리 지원 연계/);
  assert.deepEqual(buttons().map((e) => e.props.label), [
    "전화 1533-8119", "홈페이지", "전화 132", "홈페이지", "전화 132", "홈페이지", "전화 110", "홈페이지",
  ]);
  assert.doesNotMatch(text(shown), /변호사|나의 변호사|지역/);
  await act(async () => root.unmount());
});

test("카드: 전화를 누르면 tel: 링크로 전화 앱을 열고, 홈페이지는 브라우저로 연다", async () => {
  const root = await renderCard({ category: "교통사고" });
  await act(async () => button("손해보험협회 과실비율 정보포털 전화 02-3702-8500").props.onPress());
  assert.deepEqual(opened, ["tel:0237028500"]);
  await act(async () => button("정부민원안내콜센터 홈페이지 열기").props.onPress());
  assert.deepEqual(opened, ["tel:0237028500", "https://www.110.go.kr"]);
  assert.deepEqual(alerts, []);
  await act(async () => root.unmount());
});

test("카드: AI 내용이 없으면 질문·자료를 숨기고, 기타는 공통 기관만 보인다", async () => {
  let root = await renderCard({ category: "기타" });
  assert.deepEqual(byName("AiList"), []);
  assert.deepEqual(buttons().map((e) => e.props.accessibilityLabel), [
    "대한법률구조공단 전화 132",
    "대한법률구조공단 홈페이지 열기",
    "정부민원안내콜센터 전화 110",
    "정부민원안내콜센터 홈페이지 열기",
  ]);
  await act(async () => root.unmount());

  // 질문만 있으면 질문 묶음만 보인다.
  root = await renderCard({ category: "폭행", lawyer: { questions: ["처벌은 어떻게 되나요?"], documents: [] } });
  assert.deepEqual(byName("AiList").map((e) => e.props.title), ["상담할 때 물어볼 질문"]);
  assert.ok(button("경찰 신고 전화 112"));
  await act(async () => root.unmount());
});

test("카드: 물어볼 질문·챙겨 갈 자료는 내용만 보이고 'AI 작성' 표시는 없다", async () => {
  const root = await renderCard({ category: "전세사기", lawyer: AI });
  const lists = byName("AiList").map((e) => text(e.type(e.props)));
  assert.equal(lists.length, 2);
  assert.match(lists[0], /상담할 때 물어볼 질문/);
  assert.match(lists[0], /보증금은 언제 받나요\?/);
  assert.match(lists[1], /챙겨 갈 자료/);
  assert.match(lists[1], /임대차계약서/);
  for (const list of lists) assert.doesNotMatch(list, /AI 작성/);
  await act(async () => root.unmount());
});
