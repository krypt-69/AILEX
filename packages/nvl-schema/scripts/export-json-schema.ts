import { zodToJsonSchema } from "zod-to-json-schema";
import { writeFileSync, mkdirSync } from "node:fs";
import { Scene } from "../src/scene.js";

mkdirSync("dist", { recursive: true });
const schema = zodToJsonSchema(Scene, { name: "Scene" });
writeFileSync("dist/scene.schema.json", JSON.stringify(schema, null, 2));
console.log("wrote dist/scene.schema.json");
