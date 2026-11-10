import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { finalizePresentation } from 'file:///C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1104.22356/skills/presentations/container_tools/artifact_tool_utils.mjs';
const root = 'D:/Grad/轨迹博弈研究/batches/G013_act_background_20261109';
const source = root + '/work/用户当前版.pptx';
const receipt = await finalizePresentation({
  workspaceDir: root,
  candidatePath: root + '/work/draft.pptx',
  finalPath: root + '/output/开题答辩_含选题背景.pptx',
  pythonExecutable: 'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',
  integrityValidatorPath: 'C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1104.22356/skills/presentations/container_tools/inspect_presentation_package_integrity.py',
  layoutValidatorPath: 'C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1104.22356/skills/presentations/container_tools/inspect_presentation_layout_geometry.py',
  layoutArgs: ['--expected-slide-size-emu','12192000,6858000','--validate-heading-fit',
    ...[4, 5, 16, 17, 20].flatMap((page) => ['--require-native-table-slide', String(page)])],
  explicitTotalSlideCount: 21,
  requiredNativeTableOwnerSlides: [4, 5, 16, 17, 20],
  fontPolicy: { basis: 'reference', families: ['微软雅黑', 'Aptos'], referencePath: source,
    referenceSha256: crypto.createHash('sha256').update(await fs.readFile(source)).digest('hex') },
  verifyArtifactToolImport: true,
  receiptPath: root + '/qa/finalizer.json',
});
console.log(JSON.stringify({sha:receipt.finalSha256, package:receipt.packageIntegrity.status, slides:receipt.presentationLayout.slide_count, findings:receipt.presentationLayout.finding_count}));
