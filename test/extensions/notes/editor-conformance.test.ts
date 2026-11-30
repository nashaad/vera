import { openPageEditor } from "./editor-conformance-adapter.ts";
import { runEditorConformance } from "./editor-conformance-suite.ts";

runEditorConformance("Notes editor", openPageEditor);
