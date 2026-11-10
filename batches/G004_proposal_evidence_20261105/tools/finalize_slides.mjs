import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {finalizePresentation} from 'file:///C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations/container_tools/artifact_tool_utils.mjs';
const base='D:/Grad/轨迹博弈研究/batches/G004_proposal_evidence_20261105';
const skill='C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const ref=`${base}/backup/开题答辩_图解优化版.pptx`;
const sha=crypto.createHash('sha256').update(await fs.readFile(ref)).digest('hex');
const r=await finalizePresentation({workspaceDir:base,candidatePath:`${base}/work/draft.pptx`,finalPath:`${base}/output/开题答辩_图解优化版_v9.pptx`,pythonExecutable:'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',integrityValidatorPath:`${skill}/container_tools/inspect_presentation_package_integrity.py`,layoutValidatorPath:`${skill}/container_tools/inspect_presentation_layout_geometry.py`,layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-heading-fit','--require-native-table-slide','10','--require-native-table-slide','15'],explicitTotalSlideCount:25,requiredNativeTableOwnerSlides:[10,15],fontPolicy:{basis:'reference',families:['微软雅黑'],referencePath:ref,referenceSha256:sha},verifyArtifactToolImport:true,receiptPath:`${base}/qa/finalizer_v9.json`});
console.log(JSON.stringify({sha:r.finalSha256,package:r.packageIntegrity.status,slides:r.presentationLayout.slide_count,findings:r.presentationLayout.finding_count,warnings:r.presentationLayout.warning_count,import:r.firstPartyImport.passed}));
