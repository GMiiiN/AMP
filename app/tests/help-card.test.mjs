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
const appData = (change = {}, region) => ({ version: 1, profile: null, cases: [], draft: draft(change), region });
const AI = { field: "C0108", reason: "보증금을 돌려받지 못한 임대차 문제예요.", questions: ["보증금은 언제 받나요?"], documents: ["임대차계약서"] };

/** 컴포넌트를 함수로 불러 돌려준 요소를 shown 에 둔다(훅은 Probe 안에서 돈다). */
let shown;
function Probe({ render }) {
  shown = render();
  return null;
}
const find = (predicate) => [...elements(shown)].filter(predicate);
const byName = (name) => find((e) => e.type?.name === name);

// ---------- 결과 화면: 옛 결과의 분야·이유를 넘기지 않기 ----------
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

test("결과 화면: 내용을 고친 뒤 재요청이 실패하면 카드에 옛 분야·이유를 넘기지 않고, 고른 분야도 버린다", async () => {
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
  assert.equal(first.props.lawyer.field, "C0108");
  assert.equal(first.props.category, "전세사기");

  // 내용을 고치면(상황 입력 화면이 결과를 비운다) 새로 요청하고, 그동안 카드를 숨긴다.
  await act(async () =>
    store.update((a) => ({ ...a, draft: { ...a.draft, description: "집이 경매로 넘어갔어요", result: undefined } })),
  );
  assert.equal(pending.length, 2);
  assert.equal(card(), undefined);

  // 재요청이 실패하면 카드는 기본값으로 보이고, 옛 결과의 lawyer 는 넘기지 않는다. key 가 바뀌어 고른 분야도 버린다.
  await act(async () => pending[1].fail(new Error("서버에 연결하지 못했어요.")));
  const failed = card();
  assert.ok(failed, "오류 때도 카드는 보인다");
  assert.equal(failed.props.lawyer, undefined);
  assert.notEqual(failed.key, first.key);
  assert.match(text(shown), /서버에 연결하지 못했어요/);

  // 다시 시도하는 동안에도 카드를 숨긴다.
  const retry = find((e) => e.props.label === "불러오기 재시도")[0];
  await act(async () => retry.props.onPress());
  assert.equal(pending.length, 3);
  assert.equal(card(), undefined);
  await act(async () => root.unmount());
});

// ---------- 카드 동작 ----------
let alerts, opened, fontScale;
const reactNative = new Proxy(
  {
    Alert: { alert: (...a) => alerts.push(a) },
    Linking: { openURL: async (url) => opened.push(url) },
    useWindowDimensions: () => ({ fontScale }),
    StyleSheet: { absoluteFill: {} },
  },
  { get: (parts, name) => (name in parts ? parts[name] : name === "__esModule" || (parts[name] = () => null)) },
);
const { HelpCard } = loader({
  "react-native": reactNative,
  "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
  "./ui": blank(),
  "../state/AppProvider": appProvider,
})("components/HelpCard.tsx");

async function renderCard(props, region) {
  alerts = [];
  opened = [];
  fontScale ??= 1;
  return mount(
    createElement(
      Provider,
      { initial: appData({}, region) },
      createElement(Probe, { render: () => HelpCard(props) }),
    ),
  );
}
const button = (label) => find((e) => e.props.label === label)[0];
const sheet = () => byName("PickSheet")[0].props;
const pickBox = (label) => byName("PickBox").find((e) => e.props.label === label);

test("카드: 지역 없이 [변호사 찾기]를 누르면 지역 창이 열리고, 지역을 고르면 저장하고 바로 '나의 변호사'를 연다", async () => {
  const root = await renderCard({ category: "전세사기", lawyer: AI });
  assert.equal(button("변호사 찾기").props.accessibilityLabel, "변호사 찾기");
  await act(async () => button("변호사 찾기").props.onPress());
  assert.deepEqual([sheet().open, sheet().kind], [true, "find"]);
  assert.deepEqual(opened, []);
  await act(async () => sheet().onChoose("L01"));
  assert.equal(store.data.region, "L01");
  assert.equal(sheet().open, false);
  assert.deepEqual(opened, ["https://www.klaw.or.kr/search?location1=L01&category1=C01&category2=C0108"]);
  assert.equal(pickBox("지역").props.value, "서울");
  assert.equal(button("변호사 찾기").props.accessibilityLabel, "변호사 찾기, 브라우저에서 열려요");
  await act(async () => root.unmount());
});

test("카드: 지역이 있으면 [변호사 찾기]가 바로 열고, 지역 칸에서 고르면 창만 닫는다", async () => {
  const root = await renderCard({ category: "보이스피싱" }, "L02");
  await act(async () => button("변호사 찾기").props.onPress());
  assert.deepEqual(opened, ["https://www.klaw.or.kr/search?location1=L02&category1=C03&category2=C0301"]);
  await act(async () => pickBox("지역").props.onPress());
  assert.deepEqual([sheet().open, sheet().kind], [true, "region"]);
  await act(async () => sheet().onChoose("L15"));
  assert.equal(store.data.region, "L15");
  assert.equal(opened.length, 1);
  await act(async () => root.unmount());
});

test("카드: 분야를 바꾸면 제목이 바뀌고 AI가 고른 이유를 숨긴다", async () => {
  const root = await renderCard({ category: "전세사기", lawyer: AI });
  assert.match(text(shown), /임대차 분야 변호사를 찾아보세요/);
  assert.match(text(shown), /AI가 고른 이유:/);
  await act(async () => pickBox("분야").props.onPress());
  assert.deepEqual([sheet().kind, sheet().current, sheet().aiField], ["field", "C0108", "C0108"]);
  await act(async () => sheet().onChoose("C0102"));
  assert.match(text(shown), /부동산 분야 변호사를 찾아보세요/);
  assert.doesNotMatch(text(shown), /AI가 고른 이유/);
  assert.equal(opened.length, 0);
  await act(async () => root.unmount());
});

test("카드: AI 내용이 없으면 이유·질문·자료를 숨기고, 기타는 지역만으로 찾는다", async () => {
  let root = await renderCard({ category: "기타" });
  assert.match(text(shown), /내 지역 변호사를 찾아보세요/);
  assert.match(text(shown), /분야를 고르면 목록을 좁힐 수 있어요\./);
  assert.doesNotMatch(text(shown), /AI가 고른 이유/);
  assert.deepEqual(byName("AiList"), []);
  assert.equal(pickBox("분야").props.value, "전체 분야");
  assert.deepEqual(find((e) => e.props.label && e.props.secondary).map((e) => e.props.accessibilityLabel), [
    "대한법률구조공단 전화 132",
    "대한법률구조공단 사이트 열기",
  ]);
  await act(async () => root.unmount());

  // 질문만 있으면 질문 묶음만, 긴급 번호는 기관 이름 없이 읽는다.
  root = await renderCard({ category: "폭행", lawyer: { field: "C0301", questions: ["처벌은 어떻게 되나요?"], documents: [] } });
  assert.deepEqual(byName("AiList").map((e) => e.props.title), ["변호사에게 물어볼 질문"]);
  assert.ok(button("긴급 112"));
  assert.equal(button("긴급 112").props.accessibilityLabel, "긴급 112");
  assert.doesNotMatch(text(shown), /AI가 고른 이유/);
  await act(async () => root.unmount());
});

test("카드: 큰 글씨에서는 분야·지역 칸을 위아래로 놓는다", async () => {
  fontScale = 1.5;
  const root = await renderCard({ category: "전세사기", lawyer: AI });
  const row = find((e) => e.props.style?.flexDirection && byName("PickBox").every((b) => e.props.children?.includes?.(b)))[0];
  assert.equal(row.props.style.flexDirection, "column");
  assert.equal(pickBox("분야").props.big, true);
  fontScale = 1;
  await act(async () => root.unmount());
});
