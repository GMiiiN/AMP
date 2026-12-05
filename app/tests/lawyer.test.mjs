import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENCY,
  AID,
  DEFAULT_FIELD,
  FIELDS,
  REGIONS,
  callAgency,
  fieldName,
  helpView,
  klawUrl,
  parseLawyer,
} from "../src/domain/lawyer.ts";
import { categories } from "../src/domain/model.ts";
import { isWebUrl, openWebSource } from "../src/services/officialSource.ts";

const AI = {
  field: "C0108",
  reason: "계약이 끝났는데 보증금을 돌려받지 못한 임대차 문제예요.",
  questions: ["보증금을 돌려받으려면 어떤 절차부터 시작해야 하나요?", "집이 경매로 넘어가면 보증금은 어떻게 되나요?", "이사해야 한다면 그 전에 꼭 해 둘 일이 있나요?"],
  documents: ["임대차계약서(확정일자 포함)", "보증금을 보낸 이체 내역", "집주인과 주고받은 문자·통화 기록"],
};

test("분야·지역 목록은 기획서와 같은 개수이고, 모든 상담 분야에 기본 분야가 있다", () => {
  assert.equal(REGIONS.length, 16);
  assert.equal(FIELDS.length, 18);
  assert.deepEqual(FIELDS.at(-1), ["", "전체 분야"]);
  for (const c of categories) {
    assert.ok(c.name in DEFAULT_FIELD, c.name);
    assert.ok(fieldName(DEFAULT_FIELD[c.name]), c.name);
  }
});

test("AI가 고른 분야와 이유, 질문·자료를 보여 준다", () => {
  const view = helpView("전세사기", AI);
  assert.equal(view.field, "C0108");
  assert.equal(fieldName(view.field), "임대차");
  assert.equal(view.reason, AI.reason);
  assert.equal(view.questions.length, 3);
  assert.equal(view.documents.length, 3);
  assert.deepEqual(view.agencies.map((a) => a.name), ["HUG 전세피해지원센터", "대한법률구조공단"]);
});

test("사용자가 분야를 바꾸면 AI가 고른 이유를 숨긴다", () => {
  const view = helpView("전세사기", AI, "C0102");
  assert.equal(view.field, "C0102");
  assert.equal(view.reason, undefined);
  assert.equal(view.aiField, "C0108");
  assert.equal(helpView("전세사기", AI, "").field, "");
});

test("AI가 실패하면 상담 분야의 기본 분야와 기관만 보여 준다", () => {
  const view = helpView("보이스피싱", undefined);
  assert.equal(fieldName(view.field), "형사 일반");
  assert.equal(view.reason, undefined);
  assert.deepEqual(view.questions, []);
  assert.deepEqual(view.documents, []);
  assert.deepEqual(view.agencies.map((a) => a.name), ["전기통신금융사기 통합대응단", "대한법률구조공단"]);
  // 기타는 정해 둔 분야가 없어 지역만으로 찾고, 기관은 대한법률구조공단 한 번만.
  const other = helpView("기타", undefined);
  assert.equal(other.field, "");
  assert.deepEqual(other.agencies, [AID]);
  assert.deepEqual(helpView("상속", undefined).agencies, [AID]);
});

test("기타 상담도 AI가 분야를 고르면 그 분야를 쓴다", () => {
  assert.equal(helpView("기타", { ...AI, field: "C0101" }).field, "C0101");
});

test("서버의 lawyer 값이 틀려도 오류 없이 그 값만 버린다", () => {
  assert.equal(parseLawyer(undefined), undefined);
  assert.equal(parseLawyer("C0108"), undefined);
  assert.equal(parseLawyer([AI]), undefined);
  assert.deepEqual(parseLawyer(AI), AI);
  // 목록에 없는 분야는 이유와 함께 버린다.
  assert.deepEqual(parseLawyer({ ...AI, field: "C0201" }), { field: undefined, reason: undefined, questions: AI.questions, documents: AI.documents });
  assert.deepEqual(parseLawyer({ field: "C07", reason: 3, questions: ["  ", 1, "질문?", "b", "c", "d"], documents: "x" }),
    { field: "C07", reason: undefined, questions: ["질문?", "b", "c"], documents: [] });
  assert.equal(parseLawyer({ field: "", questions: [], documents: [] }), undefined);
  // AI가 고른 분야가 화면 목록에 없으면 기본 분야를 쓴다.
  assert.equal(helpView("교통사고", { field: "C9999", questions: [], documents: [] }).field, "C0107");
});

test("'나의 변호사' 주소는 지역과 분야 코드로 만든다", () => {
  assert.equal(klawUrl("L01", "C0108"), "https://www.klaw.or.kr/search?location1=L01&category1=C01&category2=C0108");
  assert.equal(klawUrl("L02", "C07"), "https://www.klaw.or.kr/search?location1=L02&category1=C07");
  assert.equal(klawUrl("L15", ""), "https://www.klaw.or.kr/search?location1=L15");
});

test("[변호사 찾기]는 '나의 변호사' 검색 결과를 연다", async () => {
  const opened = [];
  const alerts = [];
  for (const [region] of REGIONS)
    for (const [field] of FIELDS) assert.ok(isWebUrl(klawUrl(region, field)));
  openWebSource(klawUrl("L01", helpView("전세사기", AI).field), (...a) => alerts.push(a), async (u) => opened.push(u));
  assert.deepEqual(opened, ["https://www.klaw.or.kr/search?location1=L01&category1=C01&category2=C0108"]);
  assert.deepEqual(alerts, []);
});

test("기관 사이트는 모두 https라 바로 열 수 있다", () => {
  for (const a of [AID, ...Object.values(AGENCY)]) assert.ok(isWebUrl(a.url), a.url);
});

test("전화는 숫자만 넘기고, 열지 못하면 번호를 알려 준다", async () => {
  const opened = [];
  callAgency("16612642", "전화 1661-2642", () => {}, async (u) => opened.push(u));
  assert.deepEqual(opened, ["tel:16612642"]);
  const alerts = [];
  callAgency("112", "긴급 112", (...a) => alerts.push(a), () => Promise.reject(Error("x")));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(alerts, [["전화를 걸 수 없어요", "112로 직접 전화해 주세요."]]);
});

test("전화 실패 안내의 조사는 끝자리 소리를 따른다(1350으로, 132로, 1377로)", async () => {
  const alerts = [];
  const fail = () => Promise.reject(Error("x"));
  for (const [number, label] of [["1350", "전화 1350"], ["132", "전화 132"], ["1377", "전화 1377"], ["16612642", "전화 1661-2642"]])
    callAgency(number, label, (...a) => alerts.push(a[1]), fail);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(alerts, [
    "1350으로 직접 전화해 주세요.",
    "132로 직접 전화해 주세요.",
    "1377로 직접 전화해 주세요.",
    "1661-2642로 직접 전화해 주세요.",
  ]);
});

test("앱과 서버의 변호사 분야 목록(코드·이름·순서)이 같다", async () => {
  const { readFileSync } = await import("node:fs");
  const schemas = readFileSync(new URL("../../server/app/schemas.py", import.meta.url), "utf8");
  const block = schemas.slice(schemas.indexOf("LAWYER_FIELDS = {"), schemas.indexOf("}", schemas.indexOf("LAWYER_FIELDS = {")));
  const server = [...block.matchAll(/'(C\d+)': '([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(server, FIELDS.filter(([code]) => code));
});
