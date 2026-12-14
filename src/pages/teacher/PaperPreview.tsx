import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { App as AntApp, Button, Spin } from 'antd';
import { api } from '../../api';
import type { PaperDetail } from '../../../shared/types';
import { EmptyState, Page } from '../../ui';
import { TeacherPaperPreview } from './TeacherPaperPreview';

interface PreviewLocationState {
  fromPapers?: boolean;
}

/** 试卷库的独立预览页：长试卷不再放进弹窗，避免滚动穿透和背景跟着移动。 */
export function TeacherPaperPreviewPage() {
  const { id } = useParams();
  const paperId = Number(id);
  const navigate = useNavigate();
  const location = useLocation();
  const { message } = AntApp.useApp();
  const [paper, setPaper] = useState<PaperDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!Number.isInteger(paperId) || paperId <= 0) {
      setLoadFailed(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const detail = await api<PaperDetail>(`/api/teacher/papers/${paperId}`);
      setPaper(detail);
      setLoadFailed(false);
    } catch (err) {
      setLoadFailed(true);
      void message.error(err instanceof Error ? err.message : '加载试卷失败');
    } finally {
      setLoading(false);
    }
  }, [message, paperId]);

  useEffect(() => {
    void load();
  }, [load]);

  const fromPapers = Boolean((location.state as PreviewLocationState | null)?.fromPapers);
  function goBack() {
    if (fromPapers) navigate(-1);
    else navigate('/teacher/papers');
  }

  if (!paper) {
    if (loading) {
      return <Page className="teacher-paper-workspace"><Spin /></Page>;
    }
    return (
      <Page className="teacher-paper-workspace">
        <EmptyState
          title="试卷暂不可用"
          description={loadFailed ? '试卷可能已被删除，或加载失败。' : undefined}
          action={<Button onClick={goBack}>返回试卷库</Button>}
        />
      </Page>
    );
  }

  return (
    <Page className="teacher-paper-workspace">
      <TeacherPaperPreview
        exam={{
          title: paper.title,
          description: paper.description,
          questions: paper.questions,
          sections: paper.sections,
          totalScore: paper.totalScore,
        }}
        onBack={goBack}
        backLabel="返回试卷库"
        draft={false}
      />
    </Page>
  );
}
