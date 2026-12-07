import { HtmlPluginOpMode } from './HtmlPluginOpMode';

export function previewModeMessage(mode: HtmlPluginOpMode, language: string): string {
 const chinese = language.startsWith('zh');
 if (mode === HtmlPluginOpMode.Unrestricted) {
  return chinese
   ? '交互预览 · 已允许网页脚本运行，请仅打开可信 HTML。可在插件设置中切换模式。'
   : 'Interactive preview · Page scripts are enabled. Open only trusted HTML. Change the mode in plugin settings.';
 }
 return chinese
  ? '受限预览 · 网页脚本受限，按钮和页签可能无法交互。可信页面可在插件设置中切换为 Unrestricted，重新打开文件后生效。'
  : 'Restricted preview · Page scripts are restricted; buttons and tabs may not work. For trusted HTML, select Unrestricted in plugin settings and reopen the file.';
}
