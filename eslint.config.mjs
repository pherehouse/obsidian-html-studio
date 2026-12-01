import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
export default defineConfig([
  { ignores: ["main.js", "node_modules/**", "tests/**"] },
  ...obsidianmd.configs.recommended,
  { languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["eslint.config.*", "esbuild.config.mjs"] } } } },
]);
