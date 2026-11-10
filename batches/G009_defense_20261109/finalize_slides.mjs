import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {finalizePresentation} from 'file:///C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations/container_tools/artifact_tool_utils.mjs';
const root='D:/Grad/轨迹博弈研究/batches/G009_defense_20261109';
const skill='C:/Users/UID06604/.codex/plugins/cache/openai-primary-runtime/presentations/26.1026.10807/skills/presentations';
const ref=`${root}/backup/开题答辩_图解优化版.pptx`;
const sha=crypto.createHash('sha256').update(await fs.readFile(ref)).digest('hex');
const result=await finalizePresentation({workspaceDir:root,candidatePath:`${root}/work/draft.pptx`,finalPath:`${root}/output/开题答辩_表头修订.pptx`,pythonExecutable:'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',integrityValidatorPath:`${skill}/container_tools/inspect_presentation_package_integrity.py`,layoutValidatorPath:`${skill}/container_tools/inspect_presentation_layout_geometry.py`,layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-heading-fit','--require-native-table-slide','3','--require-native-table-slide','4','--require-native-table-slide','15','--require-native-table-slide','16','--require-native-table-slide','19'],explicitTotalSlideCount:21,requiredNativeTableOwnerSlides:[3,4,15,16,19],fontPolicy:{basis:'reference',families:['微软雅黑'],referencePath:ref,referenceSha256:sha},verifyArtifactToolImport:true,receiptPath:`${root}/qa/finalizer-v7.json`});
console.log(JSON.stringify({sha:result.finalSha256,package:result.packageIntegrity.status,slides:result.presentationLayout.slide_count,findings:result.presentationLayout.finding_count,warnings:result.presentationLayout.warning_count,import:result.firstPartyImport.passed}));
