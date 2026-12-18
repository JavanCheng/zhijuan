import { useEffect, useState } from 'react';
import type { ImportResult } from '../../../shared/types';
import type { AiConfigPublic } from '../../../shared/ai';
import { api } from '../../api';
import { QuestionImportPanel } from './QuestionImportPanel';
import { QuestionImportPreview } from './QuestionImportPreview';

const WORD_IMPORT_PATH = '/api/teacher/papers/import';
const AI_IMPORT_PATH = '/api/teacher/papers/ai-import';
const AI_VALIDATE_PATH = '/api/teacher/papers/ai-validate';

/** 试卷库的解析预览流程：解析结果只进入本地编辑状态，保存由页面统一处理。 */
export function PaperImportFlow({
  hasQuestions,
  onImported,
  onManual,
  onAiSettings,
}: {
  hasQuestions: boolean;
  onImported: (result: ImportResult) => void | Promise<void>;
  onManual: () => void;
  onAiSettings: () => void;
}) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigPublic | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    api<{ config: AiConfigPublic | null }>('/api/teacher/ai/config')
      .then((response) => {
        if (active) setAiConfig(response.config);
      })
      .catch(() => {
        if (active) setAiConfig(null);
      })
      .finally(() => {
        if (active) setAiConfigLoaded(true);
      });
    return () => { active = false; };
  }, []);

  async function confirmImport() {
    if (!result || confirming) return;
    setConfirming(true);
    try {
      await onImported(result);
      setPreviewOpen(false);
      setResult(null);
      setResetKey((value) => value + 1);
    } finally {
      setConfirming(false);
    }
  }

  return (
    <>
      <QuestionImportPanel
        importPath={WORD_IMPORT_PATH}
        aiImportPath={AI_IMPORT_PATH}
        aiValidatePath={AI_VALIDATE_PATH}
        hasQuestions={hasQuestions}
        aiConfig={aiConfig}
        aiConfigLoaded={aiConfigLoaded}
        resetKey={resetKey}
        onPreview={(next) => {
          setResult(next);
          setPreviewOpen(true);
        }}
        onManual={onManual}
        onAiSettings={onAiSettings}
      />
      <QuestionImportPreview
        open={previewOpen && Boolean(result)}
        result={result}
        hasQuestions={hasQuestions}
        loading={confirming}
        onCancel={() => { if (!confirming) setPreviewOpen(false); }}
        onConfirm={() => void confirmImport()}
      />
    </>
  );
}
