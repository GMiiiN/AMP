// 화면 테스트용 도구. 앱 .ts/.tsx 파일을 TypeScript 로 바꿔 실행하고, 정해 준 모듈은 가짜로 바꾼다.
// 화면을 그리지 않고 React 만 실행한다(react-dom 을 가짜 컨테이너에 붙인다). 새 의존성은 없다.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window ??= { document: {}, HTMLIFrameElement: class {} };
const require = createRequire(import.meta.url);
export const React = require("react");
const { createRoot } = require("react-dom/client");

/** 아무것도 그리지 않는 부품을 이름마다 돌려주는 모듈 */
export const blank = () =>
  new Proxy({}, { get: (parts, name) => name === "__esModule" || (parts[name] ??= () => null) });

/**
 * file 을 불러온다. replaced 는 import 경로(그대로 쓴 문자열) → 가짜 모듈.
 * 상대 경로인데 replaced 에 없으면 실제 파일을 불러오고, 패키지는 blank 로 바꾼다.
 */
export function loader(replaced) {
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
      if (id in replaced) return replaced[id];
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return require("react/jsx-runtime");
      const local = id.startsWith(".")
        ? [".ts", ".tsx"].map((ext) => resolve(dirname(file), id + ext)).find(existsSync)
        : undefined;
      return local ? load(local) : blank();
    }, exports);
    return exports;
  }
  return (path) => load(fileURLToPath(new URL(`../src/${path}`, import.meta.url)));
}

export const act = (fn) => React.act(fn);
export async function mount(element) {
  const root = createRoot({ nodeType: 11, addEventListener() {}, ownerDocument: { addEventListener() {} } });
  await act(async () => root.render(element));
  return root;
}

/** 요소 트리를 돌며 모든 요소를 낸다(props.children 과 Screen 의 footer 포함). */
export function* elements(node) {
  if (Array.isArray(node)) for (const child of node) yield* elements(child);
  else if (node?.props) {
    yield node;
    yield* elements([node.props.children, node.props.footer]);
  }
}
/** 요소 트리의 글자를 이어 붙인다. */
export function text(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return node?.props ? text([node.props.children, node.props.footer]) : "";
}
