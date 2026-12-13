export type Geometry =
  | {
      kind: "svg_path";
      d: string;                    // transform already baked in
      fillRule?: "nonzero" | "evenodd";
      original_d?: string;          // for debugging
      composed_transform?: string;  // for debugging
    }
  | {
      kind: "bbox";
      box: [number, number, number, number];
    };

export interface Component {
  id: string;
  name: string;
  geometries: Geometry[];
  bbox: [number, number, number, number];
  confidence: number;
  source: "svg_id" | "svg_path" | "segmentation_mask" | "manual";
}

export interface AssetManifest {
  asset_id: string;
  type: "image";
  source: {
    provider: "wikimedia";
    page_url: string;
    original_url: string;
    license: string;
    attribution: string;
  };
  image: {
    width: number;
    height: number;
    format: "svg" | "png" | "jpg";
    viewBox: [number, number, number, number];
  };
  components: Component[];
  supported_actions: string[];
  warnings: string[];
}

export interface Candidate {
  id: string;
  tag: string;
  original_d: string;
  transformed_d: string;
  bbox: [number, number, number, number];
  fillRule: "nonzero" | "evenodd";
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  composed_transform: string;
}

export interface ExtractResult {
  ok: boolean;
  viewBox: [number, number, number, number];
  candidates: Candidate[];
  textCount: number;
  reason?: string;
}
