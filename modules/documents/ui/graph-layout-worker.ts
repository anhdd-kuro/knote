// Lays the page graph out in a Web Worker, so that the page stays responsive
// (./graph-layout.ts).
import { layoutGraph, type GraphLine } from "@/modules/documents/graph-layout";

type Request = { nodes: { id: string }[]; edges: GraphLine[] };
self.onmessage = ({ data }: MessageEvent<Request>) => self.postMessage(layoutGraph(data.nodes, data.edges));
