import test from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORY_AGENCIES,
  COMMON_AGENCIES,
  agenciesFor,
  callAgency,
  helpView,
  parseLawyer,
} from "../src/domain/lawyer.ts";
import { categories } from "../src/domain/model.ts";
import { isWebUrl } from "../src/services/officialSource.ts";

const AI = {
  questions: ["보증금을 돌려받으려면 어떤 절차부터 시작해야 하나요?", "집이 경매로 넘어가면 보증금은 어떻게 되나요?", "이사해야 한다면 그 전에 꼭 해 둘 일이 있나요?"],
  documents: ["임대차계약서(확정일자 포함)", "보증금을 보낸 이체 내역", "집주인과 주고받은 문자·통화 기록"],
};
const names = (list) => list.map((a) => a.name);
const ALL = [...COMMON_AGENCIES, ...Object.values(CATEGORY_AGENCIES).flat()];

test("모든 상담 분야(서버 Category 10개)에 기관 목록이 있다", async () => {
  const { readFileSync } = await import("node:fs");
  const schemas = readFileSync(new URL("../../server/app/schemas.py", import.meta.url), "utf8");
  const line = schemas.match(/^Category = Literal\[(.*)\]$/m)[1];
  const server = [...line.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(CATEGORY_AGENCIES).sort(), [...server].sort());
  assert.deepEqual(categories.map((c) => c.name).sort(), [...server].sort());
});

test("상담 분야의 기관 뒤에 공통 기관(132, 110)이 붙는다", () => {
  assert.deepEqual(names(agenciesFor("전세사기")), [
    "HUG 전세피해 및 예방지원센터",
    "주택임대차분쟁조정위원회",
    "대한법률구조공단",
    "정부민원안내콜센터",
  ]);
  assert.deepEqual(names(agenciesFor("보이스피싱")), ["경찰 신고", "금융감독원", "대한법률구조공단", "정부민원안내콜센터"]);
  for (const c of categories) {
    const list = agenciesFor(c.name);
    assert.ok(list.some((a) => a.phone === "132"), c.name);
    assert.equal(list.at(-1).phone, "110", c.name);
  }
});

test("기타와 분야 없음은 공통 기관만 보인다", () => {
  assert.deepEqual(agenciesFor("기타"), COMMON_AGENCIES);
  assert.deepEqual(agenciesFor(""), COMMON_AGENCIES);
});

test("같은 기관이 겹치면 분야 쪽 소개 하나만 남긴다", () => {
  const list = agenciesFor("임금체불");
  assert.deepEqual(names(list), ["고용노동부 고객상담센터", "대한법률구조공단", "근로복지공단", "정부민원안내콜센터"]);
  assert.match(list[1].desc, /체불임금 소송 지원/);
  for (const c of categories) {
    const n = names(agenciesFor(c.name));
    assert.equal(new Set(n).size, n.length, c.name);
  }
});

test("다시 확인이 필요한 기관(분쟁조정위원회 031-738-3300, 통합대응단 1394)은 넣지 않는다", () => {
  assert.ok(!ALL.some((a) => a.phone === "1394" || a.phone === "031-738-3300"));
  assert.ok(!ALL.some((a) => /통합대응단|공동주택관리/.test(a.name)));
  assert.deepEqual(names(agenciesFor("소음공해")), [
    "층간소음 이웃사이센터",
    "중앙환경분쟁조정피해구제위원회",
    "대한법률구조공단",
    "정부민원안내콜센터",
  ]);
});

test("한국가정법률상담소(상속)는 민간 비영리 법률구조법인임을 밝힌다", () => {
  const [home] = agenciesFor("상속");
  assert.equal(home.name, "한국가정법률상담소");
  assert.match(home.desc, /민간 비영리 법률구조법인/);
});

test("기관 홈페이지는 모두 https라 바로 열 수 있고, 전화는 숫자·하이픈만 쓴다", () => {
  for (const a of ALL) {
    assert.ok(isWebUrl(a.url), a.url);
    assert.match(a.phone, /^\d[\d-]*\d$/, a.phone);
    assert.ok(a.desc, a.name);
  }
});

test("AI 질문·자료가 있으면 보여 주고, 없으면 기관만 보여 준다", () => {
  const view = helpView("전세사기", AI);
  assert.equal(view.questions.length, 3);
  assert.equal(view.documents.length, 3);
  assert.deepEqual(view.agencies, agenciesFor("전세사기"));
  const none = helpView("폭행", undefined);
  assert.deepEqual([none.questions, none.documents], [[], []]);
  assert.deepEqual(names(none.agencies), ["경찰 신고", "범죄피해자지원센터", "스마일센터", "대한법률구조공단", "정부민원안내콜센터"]);
});

test("서버의 lawyer 값이 틀려도 오류 없이 그 값만 버리고, 분야·이유는 쓰지 않는다", () => {
  assert.equal(parseLawyer(undefined), undefined);
  assert.equal(parseLawyer("C0108"), undefined);
  assert.equal(parseLawyer([AI]), undefined);
  assert.deepEqual(parseLawyer({ field: "C0108", reason: "이유", ...AI }), AI);
  assert.deepEqual(parseLawyer({ field: "C07", reason: 3, questions: ["  ", 1, "질문?", "b", "c", "d"], documents: "x" }),
    { questions: ["질문?", "b", "c"], documents: [] });
  assert.equal(parseLawyer({ field: "C0108", reason: "이유", questions: [], documents: [] }), undefined);
});

test("전화는 숫자만 넘기고, 열지 못하면 번호를 알려 준다", async () => {
  const opened = [];
  callAgency("1661-2642", () => {}, async (u) => opened.push(u));
  callAgency("02-3702-8500", () => {}, async (u) => opened.push(u));
  assert.deepEqual(opened, ["tel:16612642", "tel:0237028500"]);
  const alerts = [];
  callAgency("112", (...a) => alerts.push(a), () => Promise.reject(Error("x")));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(alerts, [["전화를 걸 수 없어요", "112로 직접 전화해 주세요."]]);
});

test("전화 실패 안내의 조사는 끝자리 소리를 따른다(1350으로, 132로, 1377로)", async () => {
  const alerts = [];
  const fail = () => Promise.reject(Error("x"));
  for (const phone of ["1350", "132", "1377", "1661-2642"]) callAgency(phone, (...a) => alerts.push(a[1]), fail);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(alerts, [
    "1350으로 직접 전화해 주세요.",
    "132로 직접 전화해 주세요.",
    "1377로 직접 전화해 주세요.",
    "1661-2642로 직접 전화해 주세요.",
  ]);
});
