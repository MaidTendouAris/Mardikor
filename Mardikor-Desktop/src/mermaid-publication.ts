import { renderDiagram } from "./services/mermaid-renderer";

Object.assign(window, { renderMdkDiagram: renderDiagram });
