import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// 상담 화면 코드를 실제 React 로 실행하고 서버로 나가는 요청을 센다.
// 화면을 그리지는 않는다. 화면 함수가 돌려준 요소에서 버튼과 입력칸을 찾아 쓰고, 서버 응답은 테스트가 직접 보낸다.
process.env.EXPO_PUBLIC_USE_API = "true";
process.env.EXPO_PUBLIC_API_URL = "http://test";
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { document: {}, HTMLIFrameElement: class {} };
const require = createRequire(import.meta.url);
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act, createElement } = React;

// ---------- 앱 코드 불러오기 ----------
const Focused = React.createContext(true);
let navigate;
const replaced = {
  react: React,
  "react/jsx-runtime": require("react/jsx-runtime"),
  "@react-native-async-storage/async-storage": { __esModule: true, default: { removeItem: async () => {} } },
  "expo-document-picker": {
    getDocumentAsync: async () => ({ canceled: false, assets: [{ name: "계약서.pdf", size: 1024, mimeType: "application/pdf" }] }),
  },
  "expo-router": {
    useIsFocused: () => React.useContext(Focused),
    router: {
      push: (path) => navigate((routes) => [...routes, path]),
      back: () => navigate((routes) => routes.slice(0, -1)),
      dismissAll: () => {},
      replace: () => navigate(() => []),
    },
  },
};
/** 버튼·입력칸 같은 화면 부품과 나머지 패키지는 아무것도 그리지 않는 부품으로 대신한다. */
const blank = new Proxy({}, { get: (parts, name) => name === "__esModule" || (parts[name] ??= () => null) });
const modules = {};
function load(file) {
  if (modules[file]) return modules[file];
  const exports = (modules[file] = {});
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  new Function("require", "exports", outputText)((id) => {
    if (replaced[id]) return replaced[id];
    const local = [".ts", ".tsx"].map((ext) => resolve(dirname(file), id + ext)).find(existsSync);
    const part = id.includes("/components/") && local?.endsWith(".tsx");
    return local && !part ? load(local) : blank;
  }, exports);
  return exports;
}
const source = (path) => load(fileURLToPath(new URL(`../src/${path}`, import.meta.url)));
const { AppProvider, useApp } = source("state/AppProvider.tsx");
const { Situation, Questions, Result, Save } = source("screens/Consultation.tsx");
const { CategoryGrid } = source("screens/Home.tsx");
const { requestBody } = source("services/consultation.ts");
const screens = {
  "/categories": CategoryGrid,
  "/situation": Situation,
  "/questions": Questions,
  "/result": Result,
  "/save": Save,
};

// ---------- 화면 스택: 위에 다른 화면이 열려도 아래 화면은 살아 있다 ----------
let root, app, shown;
/** 화면 함수를 실행하고, 맨 위에 보이는 화면이 돌려준 요소를 shown 에 둔다. */
function Shown({ path }) {
  const element = screens[path]({});
  const focused = React.useContext(Focused);
  React.useEffect(() => {
    if (focused) shown = element;
  });
  return null;
}
function Stack() {
  const [routes, setRoutes] = React.useState(["/categories"]);
  const [action, setAction] = React.useState(null);
  const store = useApp();
  React.useEffect(() => {
    app = store;
    // expo-router 처럼 누른 다음 커밋에서 화면을 옮긴다.
    navigate = (move) => setAction({ move });
  });
  React.useEffect(() => {
    if (action) setRoutes(action.move);
  }, [action]);
  return routes.map((path, i) =>
    createElement(Focused, { key: i + path, value: i === routes.length - 1 }, createElement(Shown, { path })),
  );
}

// ---------- 조작 ----------
function* elements(node) {
  if (Array.isArray(node)) for (const child of node) yield* elements(child);
  else if (node?.props) {
    yield node.props;
    yield* elements([node.props.children, node.props.footer]);
  }
}
function text(node) {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join(" ");
  return node?.props ? text([node.props.children, node.props.footer]) : "";
}
const shownText = () => text(shown);
const find = (label) =>
  [...elements(shown)].findLast(
    (p) => p.label === label || p.accessibilityLabel === label || (p.onPress && text(p.children).trim() === label),
  );
const press = (label) => {
  const target = find(label);
  assert.ok(target && !target.disabled, `누를 수 없음: ${label}`);
  return act(async () => target.onPress());
};
const type = (label, value) => act(async () => find(label).onChangeText(value));
const back = async (times = 1) => {
  while (times--) await act(async () => navigate((routes) => routes.slice(0, -1)));
};

// ---------- 서버 ----------
let pending, sent;
globalThis.fetch = (url, { body }) =>
  new Promise((done) => {
    const request = { kind: url.split("/").pop(), ...JSON.parse(body), done };
    pending.push(request);
    sent.push(request);
  });
const summary = (r) => `<${[r.category, r.date, r.amount, r.description, r.answers].join("|")}>`;
function reply(request, ok = true) {
  pending = pending.filter((r) => r !== request);
  let data = { mode: "rag", summary: summary(request), precedents: [], notice: "" };
  if (request.kind === "questions")
    data = { questions: [`${request.description}?`, "둘째 질문?", "셋째 질문?"], mode: "generated" };
  if (!ok) data = { error: { message: `실패: ${request.description}` } };
  return act(async () => request.done({ ok, json: async () => data }));
}
async function replyAll() {
  while (pending.length) await reply(pending[0]);
}
/** 지난번에 확인한 뒤로 보낸 요청 종류 */
const requests = () => sent.splice(0).map((r) => r.kind);

const DESCRIPTION = "어떤 일이 있었나요?";
beforeEach(async () => {
  pending = [];
  sent = [];
  root = createRoot({ nodeType: 11, addEventListener() {}, ownerDocument: { addEventListener() {} } });
  await act(async () => root.render(createElement(AppProvider, null, createElement(Stack))));
  await press("임금체불 상담 시작");
  await type("발생일", "20260101");
  await type("관련 금액 (선택 · 원)", "20000");
  await type(DESCRIPTION, "월급");
  await press("추가 질문으로");
});
afterEach(async () => {
  await replyAll();
  await act(async () => root.unmount());
});
/** 추가 질문에 답하고 결과 화면으로 간다. */
async function openResult() {
  await replyAll();
  for (const next of ["다음 질문", "다음 질문", "정리 결과 보기"]) {
    await act(async () => [...elements(shown)].find((p) => p.accessibilityRole === "radio").onPress());
    await press(next);
  }
}

test("내용을 고치는 동안에는 결과와 질문을 요청하지 않고, 결과 화면으로 돌아오면 새 내용으로 한 번만 요청한다", async () => {
  await openResult();
  await replyAll();
  assert.deepEqual(requests(), ["questions", "result"]);
  await press("내용 수정하기");
  for (const value of ["월급이", "월급이 안", "월급이 안 나와요"]) {
    await type(DESCRIPTION, value);
    await replyAll();
  }
  assert.deepEqual(requests(), []);
  await back();
  assert.equal(pending[0].description, "월급이 안 나와요");
  await replyAll();
  assert.deepEqual(requests(), ["result"]);
  assert.match(shownText(), /<임금체불\|2026-01-01\|20000\|월급이 안 나와요\|/);
});

const edits = {
  분야: () => press("교통사고"),
  날짜: () => type("발생일", "20260102"),
  금액: () => type("관련 금액 (선택 · 원)", "30000"),
  답변: async () => {
    await press("추가 질문으로");
    await press("잘 모르겠어요");
    await back();
  },
};
for (const [name, edit] of Object.entries(edits))
  test(`${name}만 고치고 돌아와도 옛 결과 대신 새 결과를 한 번 받아 보여 주고, 저장에도 남긴다`, async () => {
    await openResult();
    await replyAll();
    const old = summary(sent.at(-1));
    requests();
    await press("내용 수정하기");
    await edit();
    await replyAll();
    assert.deepEqual(requests(), []);
    await back();
    assert.ok(!shownText().includes(old), "새 결과를 기다리는 동안 옛 결과를 보여 주지 않는다");
    assert.equal(find("내 사건으로 저장").disabled, true);
    const [request] = pending;
    await replyAll();
    assert.deepEqual(requests(), ["result"]);
    assert.notEqual(summary(request), old);
    assert.ok(shownText().includes(summary(request)));
    await press("내 사건으로 저장");
    await press("사건 저장하기");
    assert.equal(app.data.cases[0].result.summary, summary(request));
    assert.deepEqual(requests(), [], "저장하면서 비운 초안으로 요청하지 않는다");
  });

test("고치지 않고 돌아오면 다시 요청하지 않는다. 결과를 기다리는 중이어도 같다", async () => {
  await openResult();
  await press("내용 수정하기");
  await back();
  assert.deepEqual(requests(), ["questions", "result"]);
  await press("내용 수정하기");
  await replyAll();
  await back();
  assert.match(shownText(), /<임금체불/);
  // 질문 화면으로 돌아가 같은 답을 다시 고르고 온다.
  await back();
  await press("상황과 사실관계 정리");
  await press("정리 결과 보기");
  assert.match(shownText(), /<임금체불/);
  assert.deepEqual(requests(), []);
});

test("고치기 전에 보낸 요청의 늦은 응답은 새 내용의 결과를 덮어쓰지 않는다", async () => {
  await openResult();
  for (const value of ["두 번째", "세 번째"]) {
    await press("내용 수정하기");
    await type(DESCRIPTION, value);
    await back();
  }
  const [first, second, third] = pending;
  await reply(first);
  assert.equal(find("내 사건으로 저장").disabled, true);
  await reply(third);
  await reply(second, false);
  assert.match(shownText(), /<임금체불.*세 번째/);
  assert.doesNotMatch(shownText(), /실패/);
});

test("결과를 받지 못하면 재시도 버튼으로만 다시 요청하고, 내용을 고치면 돌아왔을 때 새로 요청한다", async () => {
  await openResult();
  await reply(pending[0], false);
  requests();
  await press("내용 수정하기");
  await back();
  assert.match(shownText(), /실패: 월급/);
  assert.deepEqual(requests(), []);
  await press("불러오기 재시도");
  assert.deepEqual(requests(), ["result"]);
  await reply(pending[0], false);
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await back();
  assert.deepEqual(requests(), ["result"]);
  await replyAll();
  assert.match(shownText(), /<임금체불.*새 내용/);
  assert.doesNotMatch(shownText(), /실패/);
});

test("추가 질문은 그 화면으로 돌아왔을 때 새 내용으로 한 번만 요청한다", async () => {
  await openResult();
  await replyAll();
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await back();
  await replyAll();
  requests();
  await back();
  await replyAll();
  assert.deepEqual(requests(), ["questions"]);
  assert.match(shownText(), /새 내용\?/);
});

test("질문을 기다리다 상황 입력에 다녀와도 같은 내용이면 다시 요청하지 않고, 고쳤으면 새 내용으로 요청한다", async () => {
  await back();
  await press("추가 질문으로");
  assert.deepEqual(requests(), ["questions"]);
  await back();
  await type(DESCRIPTION, "새 내용");
  await press("추가 질문으로");
  assert.deepEqual(requests(), ["questions"]);
  await replyAll();
  assert.match(shownText(), /새 내용\?/);
});

test("질문을 기다리다 결과 화면으로 돌아와도 결과는 한 번만 요청하고, 늦게 온 질문이 그 결과를 지우지 않는다", async () => {
  await openResult();
  await replyAll();
  requests();
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await press("추가 질문으로");
  await back(2);
  const [questions, result] = pending;
  await reply(result);
  await reply(questions);
  assert.deepEqual(requests(), ["questions", "result"]);
  assert.match(shownText(), /<임금체불.*새 내용/);
  assert.ok(app.data.draft.result);
});

test("고친 뒤 추가 질문을 거쳐 결과로 가도 한 번씩만 요청하고, 앞서 본 결과 화면도 새 결과를 보여 준다", async () => {
  await openResult();
  await replyAll();
  requests();
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await press("추가 질문으로");
  await openResult();
  await replyAll();
  assert.deepEqual(requests(), ["questions", "result"]);
  await back(3);
  assert.match(shownText(), /<임금체불.*새 내용/);
  assert.deepEqual(requests(), []);
});

test("분야 화면으로 돌아가 다른 분야를 고르면 질문과 결과를 새로 받는다", async () => {
  await openResult();
  await replyAll();
  requests();
  await back(3);
  await press("교통사고 상담 시작");
  await press("추가 질문으로");
  await openResult();
  await replyAll();
  assert.deepEqual(requests(), ["questions", "result"]);
  assert.match(shownText(), /<교통사고/);
});

// ---------- PR #12 검토 지적 ----------
const answerButton = () => [...elements(shown)].find((p) => p.accessibilityRole === "radio");

test("상황을 고쳐 새 질문을 받으면 앞서 열어 둔 질문 화면도 첫 질문부터 보여 준다", async () => {
  await openResult();
  await replyAll();
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await press("추가 질문으로");
  await replyAll();
  // 새로 쌓인 질문 화면 → 수정 화면 → 결과 화면 → 처음 질문 화면
  await back(3);
  await replyAll();
  assert.match(shownText(), /새 내용\?/);
  assert.ok(find("다음 질문"), "셋째 질문이 아니라 첫 질문이다");
  requests();
  for (const next of ["다음 질문", "다음 질문", "정리 결과 보기"]) {
    await act(async () => answerButton().onPress());
    await press(next);
  }
  assert.deepEqual(requests(), ["result"]);
  assert.deepEqual(pending[0].answers, ["네", "네", "상황과 사실관계 정리"], "세 답을 모두 넣어 요청한다");
});

/** 결과 요청에 보낸 답. 서버는 빈 답("")은 200으로 받고 null 은 422로 거절한다. */
const resultAnswers = () => sent.filter((r) => r.kind === "result").map((r) => r.answers);
// 테스트 서버의 질문은 설명으로만 만들므로 금액을 고치면 같은 질문을 다시 받는다(분야별 고정 질문과 같은 경우).
const editAmount = (amount) => type("관련 금액 (선택 · 원)", amount);
async function answerThree() {
  for (const next of ["다음 질문", "다음 질문", "정리 결과 보기"]) {
    await act(async () => answerButton().onPress());
    await press(next);
  }
}

test("같은 질문을 다시 받아도 앞서 열어 둔 질문 화면은 첫 빈 질문을 보여 주고, 빈칸 있는 답으로 결과를 요청하지 않는다 (a)", async () => {
  await openResult(); // 결과 R1
  await replyAll();
  await press("내용 수정하기");
  await editAmount("30000");
  await press("추가 질문으로");
  await replyAll();
  await answerThree(); // 결과 R2
  await replyAll();
  await press("내용 수정하기");
  await editAmount("40000");
  await back(2); // 수정 화면 → R2 → 둘째 질문 화면
  await replyAll();
  assert.ok(find("다음 질문"), "셋째가 아니라 첫 질문이다");
  await act(async () => answerButton().onPress());
  await back(2); // → 첫 수정 화면 → R1
  await replyAll();
  assert.deepEqual(resultAnswers().at(-1), ["네"], "앞 칸이 빈 답으로 나가지 않는다");
  assert.match(shownText(), /<임금체불\|2026-01-01\|40000\|월급\|네>/);
});

test("같은 질문을 다시 받아도 앞서 열어 둔 질문 화면은 첫 빈 질문을 보여 주고, 빈칸 있는 답으로 결과를 요청하지 않는다 (b)", async () => {
  await openResult(); // 첫 결과
  await replyAll();
  await press("내용 수정하기");
  await press("추가 질문으로"); // 같은 내용, 질문·답 그대로
  await answerThree(); // 둘째 결과(같은 내용이라 요청 없음)
  await replyAll();
  await press("내용 수정하기");
  await editAmount("30000");
  await press("추가 질문으로");
  await replyAll();
  await back(3); // 새 질문 화면 → 수정 화면 → 둘째 결과 → 둘째 질문 화면
  await replyAll();
  assert.ok(find("다음 질문"), "셋째가 아니라 첫 질문이다");
  await act(async () => answerButton().onPress());
  await back(2); // → 첫 수정 화면 → 첫 결과
  await replyAll();
  assert.deepEqual(resultAnswers().at(-1), ["네"], "앞 칸이 빈 답으로 나가지 않는다");
});

test("빈칸이나 공백뿐인 답은 결과 카드와 같이 건너뜀으로 보낸다", () => {
  const body = requestBody({ category: "임금체불", date: "2026-01-01", amount: "", description: "월급", answers: [, "", " ", "네"], evidence: [], checks: [] });
  assert.deepEqual(body.answers, ["건너뜀", "건너뜀", "건너뜀", "네"]);
});

test("첫 질문에 직접 적었다 지우고 결과로 돌아가도 빈 답 대신 건너뜀으로 결과를 요청한다", async () => {
  await openResult();
  await replyAll();
  await press("내용 수정하기");
  await press("추가 질문으로"); // 같은 내용, 질문·답 그대로
  await type("직접 설명하기 (선택)", "x");
  await type("직접 설명하기 (선택)", "");
  requests();
  await back(2); // 질문 화면 → 수정 화면 → 결과 화면
  assert.deepEqual(requests(), ["result"]);
  assert.equal(pending[0].answers[0], "건너뜀");
});

test("공백뿐인 답은 결과 카드에도 건너뜀으로 보인다", async () => {
  await openResult();
  await replyAll();
  await press("내용 수정하기");
  await press("추가 질문으로");
  await type("직접 설명하기 (선택)", " ");
  await back(2);
  await replyAll();
  assert.equal(pending.length, 0);
  assert.match(shownText(), /월급\?\s+건너뜀\s+둘째 질문\?/);
});

test("한 글자 넣었다 지워 원래대로 돌아오면 받은 결과와 질문을 그대로 쓰고 다시 요청하지 않는다", async () => {
  await openResult();
  await replyAll();
  const old = summary(sent.at(-1));
  requests();
  await press("내용 수정하기");
  await type(DESCRIPTION, "월급x");
  await type(DESCRIPTION, "월급");
  await back();
  assert.ok(shownText().includes(old));
  assert.equal(find("내 사건으로 저장").disabled, false);
  await back();
  assert.ok(find("정리 결과 보기"), "답도 남아 있다");
  assert.deepEqual(requests(), []);
});

for (const [name, edit] of Object.entries({
  "설명을 비우고": () => type(DESCRIPTION, ""),
  '날짜를 "2026"만 쓰고': () => type("발생일", "2026"),
}))
  test(`${name} 돌아오면 결과·질문을 요청하지 않고 내용을 고치도록 안내한다`, async () => {
    await openResult();
    await replyAll();
    requests();
    await press("내용 수정하기");
    await edit();
    await back();
    assert.match(shownText(), /내용 수정하기.*고쳐 주세요/);
    assert.doesNotMatch(shownText(), /재시도/);
    await back();
    assert.match(shownText(), /이전.*고쳐 주세요/);
    assert.deepEqual(requests(), []);
  });

test("질문을 기다리는 동안에는 직접 설명하기 입력란을 쓸 수 없다", async () => {
  assert.equal(find("직접 설명하기 (선택)").editable, false);
  await replyAll();
  assert.equal(find("직접 설명하기 (선택)").editable, true);
});

test("고친 내용의 질문이 다른 화면에 있는 동안 도착해도, 원래대로 되돌리면 받은 결과를 그대로 쓴다", async () => {
  await openResult();
  await replyAll();
  const old = summary(sent.at(-1));
  requests();
  await press("내용 수정하기");
  await type(DESCRIPTION, "새 내용");
  await press("추가 질문으로");
  await back(); // 질문을 기다리는 중에 수정 화면으로
  await replyAll(); // 새 내용의 질문이 이제 도착
  await type(DESCRIPTION, "월급");
  await back();
  assert.ok(shownText().includes(old));
  assert.deepEqual(requests(), ["questions"]);
});

test("답을 고르지 않고 넘어가려 하면 안내만 하고, 다시 불러오기 버튼은 질문 요청이 실패했을 때만 보인다", async () => {
  await reply(pending[0], false);
  assert.ok(find("질문 다시 불러오기"));
  await press("질문 다시 불러오기");
  await replyAll();
  await press("다음 질문");
  assert.match(shownText(), /답변을 선택하거나 건너뛰기를 눌러 주세요/);
  assert.equal(find("질문 다시 불러오기"), undefined);
});

const unchangedSituation = {
  "파일을 첨부했다 지우기": async () => {
    await press("사진 · 문서 · 녹음 파일 선택");
    assert.ok(app.data.draft.evidence.length === 1);
    await press("계약서.pdf 삭제");
  },
  "같은 분야 다시 누르기": () => press("임금체불"),
  "한 글자 넣었다 지우기": async () => {
    await type(DESCRIPTION, "월급x");
    await type(DESCRIPTION, "월급");
  },
  "다른 금액으로 고쳤다 되돌리기": async () => {
    await editAmount("40000");
    await editAmount("30000");
  },
};
for (const [name, change] of Object.entries(unchangedSituation)) {
  test(`고친 내용으로 결과를 받은 뒤 ${name}만 하면 그 결과를 그대로 쓰고 다시 요청하지 않는다`, async () => {
    await openResult();
    await replyAll();
    await press("내용 수정하기");
    await editAmount("30000");
    await back();
    await replyAll(); // 결과 화면을 보는 동안 새 결과가 온다
    const received = summary(sent.at(-1));
    requests();
    await press("내용 수정하기");
    await change();
    await back();
    assert.ok(shownText().includes(received));
    assert.deepEqual(requests(), []);
  });
  test(`고친 내용으로 질문을 받은 뒤 ${name}만 하면 그 질문을 그대로 쓰고 다시 요청하지 않는다`, async () => {
    await openResult();
    await replyAll();
    await press("내용 수정하기");
    await editAmount("30000");
    await press("추가 질문으로");
    await replyAll(); // 질문 화면을 보는 동안 새 질문이 온다
    await back();
    requests();
    await change();
    await press("추가 질문으로");
    assert.deepEqual(requests(), []);
    assert.ok(app.data.draft.questions);
  });
  test(`고친 내용의 결과가 다른 화면에 있는 동안 도착하고 돌아와 본 뒤 ${name}만 하면 그 결과를 그대로 쓴다`, async () => {
    await openResult();
    await replyAll();
    await press("내용 수정하기");
    await editAmount("30000");
    await back(); // 결과 요청
    await press("내용 수정하기"); // 응답 전에 다시 수정 화면으로
    await replyAll(); // 수정 화면에 있는 동안 결과 도착
    await back(); // 받은 결과를 본다
    const received = summary(sent.at(-1));
    assert.ok(shownText().includes(received));
    requests();
    await press("내용 수정하기");
    await change();
    await back();
    assert.ok(shownText().includes(received));
    assert.deepEqual(requests(), []);
  });
  test(`고친 내용의 질문이 다른 화면에 있는 동안 도착하고 돌아와 본 뒤 ${name}만 하면 그 질문을 그대로 쓴다`, async () => {
    await openResult();
    await replyAll();
    await press("내용 수정하기");
    await editAmount("30000");
    await press("추가 질문으로"); // 질문 요청
    await back(); // 응답 전에 수정 화면으로
    await replyAll(); // 수정 화면에 있는 동안 질문 도착
    await press("추가 질문으로"); // 받은 질문을 본다
    await back();
    requests();
    await change();
    await press("추가 질문으로");
    assert.deepEqual(requests(), []);
    assert.ok(app.data.draft.questions);
  });
}

test("고친 내용의 결과를 보기 전에는 첨부를 바꿔도 원래대로 되돌리면 받은 결과를 그대로 쓴다", async () => {
  await openResult();
  await replyAll();
  const old = summary(sent.at(-1));
  await press("내용 수정하기");
  await editAmount("30000");
  await back(); // 결과 요청
  await press("내용 수정하기");
  await replyAll(); // 수정 화면에 있는 동안 결과 도착
  requests();
  await press("사진 · 문서 · 녹음 파일 선택");
  await editAmount("20000");
  await back();
  assert.ok(shownText().includes(old));
  assert.equal(app.data.draft.evidence.length, 1);
  assert.deepEqual(requests(), []);
});

test("빈 답으로 보낸 결과 요청은 그 사이 건너뛰기를 눌러도 같은 요청이라 응답을 그대로 쓴다", async () => {
  await openResult();
  await replyAll();
  await press("내용 수정하기");
  await press("추가 질문으로"); // 같은 내용, 질문·답 그대로
  await type("직접 설명하기 (선택)", "x");
  await type("직접 설명하기 (선택)", "");
  requests();
  await back(2); // 결과 요청(첫 답은 건너뜀으로)
  await press("내용 수정하기");
  await press("추가 질문으로");
  await press("건너뛰기"); // 첫 답을 명시적으로 건너뜀
  await replyAll(); // 질문 화면에 있는 동안 결과 도착
  await back(2);
  assert.match(shownText(), /<임금체불\|2026-01-01\|20000\|월급\|건너뜀,네,상황과 사실관계 정리>/);
  assert.deepEqual(requests(), ["result"]);
});
