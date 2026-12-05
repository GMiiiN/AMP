import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyDraft,
  validateDraft,
  validDate,
  makeCase,
  validateAccount,
  draftQuestions,
  contentKey,
  editDraft,
  questions,
  dataForStorage,
  initialData,
} from "../src/domain/model.ts";
const good = () => ({
  ...emptyDraft(),
  category: "임금체불",
  date: "2026-01-01",
  amount: "20000",
  description: "급여 지급일이 지났습니다.",
  answers: ["네"],
  checks: [true, false, false],
});
test("rejects impossible/future dates and malformed amounts", () => {
  assert.equal(validDate("2025-02-29"), false);
  assert.equal(validDate("2024-02-29"), true);
  assert.equal(validateDraft(good()), "");
  assert.ok(validateDraft({ ...good(), date: "2999-01-01" }));
  assert.ok(validateDraft({ ...good(), amount: "-10" }));
  assert.ok(validateDraft({ ...good(), description: "  " }));
});
test("resuming a completed case preserves identity, status and history", () => {
  const d = good(),
    opts = {
      title: "급여 확인",
      memo: "메모",
      deadline: "",
      keepResult: true,
      keepEvidence: true,
      keepTodos: true,
    };
  const first = makeCase(d, opts);
  first.status = "완료";
  const next = makeCase({ ...d, description: "추가 정보" }, opts, first);
  assert.equal(next.id, first.id);
  assert.equal(next.status, "완료");
  assert.equal(next.createdAt, first.createdAt);
  assert.equal(next.history.length, 2);
  next.checks[0] = false;
  assert.equal(d.checks[0], true);
});
test("save options exclude confidential result and attachment fields", () => {
  const d = {
    ...good(),
    result: { mode: "demo", summary: "개인 내용", precedents: [], notice: "" },
    evidence: [
      { id: "a", name: "예시.pdf", size: 1, mimeType: "application/pdf" },
    ],
  };
  const c = makeCase(d, {
    title: "제목",
    memo: "",
    deadline: "",
    keepResult: false,
    keepEvidence: false,
    keepTodos: false,
  });
  assert.equal(c.description, "");
  assert.equal(c.result, undefined);
  assert.deepEqual(c.answers, []);
  assert.deepEqual(c.evidence, []);
  assert.deepEqual(c.checks, [false, false, false]);
});
test("account rejects missing consent and password mismatch", () => {
  assert.ok(
    validateAccount("사용자", "a@b.kr", "12345678", "12345678", [
      true,
      false,
      true,
    ]),
  );
  assert.ok(
    validateAccount("사용자", "a@b.kr", "12345678", "x", [true, true, true]),
  );
  assert.equal(
    validateAccount("사용자", "a@b.kr", "12345678", "12345678", [
      true,
      true,
      true,
    ]),
    "",
  );
});
test("answers pair with the questions received, or the category template", () => {
  const generated = ["계약서를 받으셨나요?", "퇴사하셨나요?", "무엇을 먼저 정리할까요?"];
  assert.deepEqual(draftQuestions({ category: "임금체불" }), questions("임금체불"));
  assert.deepEqual(
    draftQuestions({ category: "임금체불", questions: generated }),
    generated,
  );
  assert.deepEqual(
    draftQuestions({ category: "임금체불", questions: ["하나뿐"] }),
    questions("임금체불"),
  );
});
test("상황을 고치면 추가 질문·답·결과를 비우고, 첨부만 바꾸거나 같은 값을 다시 넣으면 남긴다", () => {
  const d = {
    ...good(),
    questions: ["가?", "나?", "다?"],
    questionMode: "generated",
    result: { mode: "rag", summary: "요약", precedents: [], notice: "" },
  };
  for (const change of [{ category: "상속" }, { date: "2026-01-02" }, { amount: "" }, { description: "새 내용" }]) {
    const next = editDraft(d, change);
    assert.deepEqual(next, { ...d, ...change, questions: undefined, questionMode: undefined, answers: [], result: undefined, beforeEdit: d });
  }
  const evidence = [{ id: "a", name: "예시.pdf", size: 1, mimeType: "application/pdf" }];
  assert.deepEqual(editDraft(d, { evidence }), { ...d, evidence });
  assert.deepEqual(editDraft(d, { category: d.category }), d);
});
test("고치다가 원래 내용으로 되돌리면 질문·답·결과를 되살리고, 편집 전 내용은 기기 저장과 사건 기록에 남기지 않는다", () => {
  const d = {
    ...good(),
    questions: ["가?", "나?", "다?"],
    questionMode: "generated",
    result: { mode: "rag", summary: "요약", precedents: [], notice: "" },
  };
  // 한 글자 넣었다 지운다.
  const typed = editDraft(d, { description: d.description + "x" });
  assert.equal(typed.result, undefined);
  assert.deepEqual(editDraft(typed, { description: d.description }), d);
  // 여러 칸을 고쳤다가 모두 되돌린다. 중간 값과 비교하지 않고 고치기 전 내용과 비교한다.
  let edited = editDraft(d, { amount: "1" });
  edited = editDraft(edited, { amount: "" });
  edited = editDraft(edited, { date: "2026-01-02" });
  assert.equal(edited.result, undefined);
  edited = editDraft(edited, { date: d.date });
  assert.equal(edited.result, undefined, "금액이 아직 다르다");
  assert.deepEqual(editDraft(edited, { amount: d.amount }), d);
  // 편집 전 내용은 저장하지 않는다.
  assert.equal(dataForStorage({ ...initialData(), draft: typed }).draft.beforeEdit, undefined);
  const opts = { title: "급여", memo: "", deadline: "", keepEvidence: true, keepTodos: true, keepResult: true };
  assert.equal("beforeEdit" in makeCase(typed, opts), false);
});
test("답이 같아도 질문이 다르면 다른 내용이고, 아직 답하지 않은 질문은 내용에 넣지 않는다", () => {
  const asked = { ...good(), questions: ["가?", "나?", "다?"] },
    other = { ...asked, questions: ["라?", "나?", "다?"] };
  assert.notEqual(contentKey(asked), contentKey(other));
  assert.equal(contentKey({ ...asked, answers: [] }), contentKey({ ...other, answers: [] }));
});
test("saved cases keep generated questions only together with the result", () => {
  const d = { ...good(), questions: ["가?", "나?", "다?"], questionMode: "generated" },
    opts = { title: "급여", memo: "", deadline: "", keepEvidence: true, keepTodos: true };
  const kept = makeCase(d, { ...opts, keepResult: true });
  assert.deepEqual(kept.questions, ["가?", "나?", "다?"]);
  assert.equal(kept.questionMode, "generated");
  assert.notEqual(kept.questions, d.questions);
  const dropped = makeCase(d, { ...opts, keepResult: false });
  assert.equal(dropped.questions, undefined);
  assert.deepEqual(dropped.answers, []);
});
