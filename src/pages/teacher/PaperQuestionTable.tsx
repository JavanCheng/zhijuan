import { Button, Empty, Image, Space, Table } from 'antd';
import type { TableProps } from 'antd';
import type { ReactNode } from 'react';
import type { QuestionSection, QuestionTeacher } from '../../../shared/types';
import { imageSources, scoreText, stripHtml } from '../../format';
import { Pill, SectionTag, TableSurface, TypeTag } from '../../ui';

function answerCellText(question: QuestionTeacher): string {
  if (question.type === 'code') return `${question.testCases.length} 个测试点`;
  if (question.type === 'short') return 'AI 初评 / 人工';
  const spec = question.answer;
  if (!spec) return '—';
  switch (spec.kind) {
    case 'choice':
      return spec.keys.join(' / ') || '—';
    case 'bool':
      return spec.value ? '正确' : '错误';
    case 'fill':
      return spec.blanks.map((accepted, index) => `第 ${index + 1} 空 ${accepted[0] ?? '—'}`).join('；');
    case 'reference':
      return spec.text ? '见参考答案' : '—';
    default:
      return '—';
  }
}

export function PaperQuestionTable({
  questions,
  sections,
  onEdit,
  onRemove,
  removeDisabled = false,
  emptyText = '还没有题目',
}: {
  questions: QuestionTeacher[];
  sections: QuestionSection[];
  onEdit?: (question: QuestionTeacher) => void;
  onRemove?: (question: QuestionTeacher) => void;
  removeDisabled?: boolean;
  emptyText?: ReactNode;
}) {
  const hasActions = Boolean(onEdit || onRemove);
  const columns: NonNullable<TableProps<QuestionTeacher>['columns']> = [
    { title: '题号', dataIndex: 'seq', width: 58, align: 'center' },
    ...(sections.length ? [{
      title: '大题',
      width: 116,
      render: (_: unknown, question: QuestionTeacher) => {
        const section = question.sectionIndex != null ? sections[question.sectionIndex] : undefined;
        return section ? <SectionTag section={section} /> : <span className="text-[12px] text-ui-tertiary">—</span>;
      },
    }] : []),
    { title: '题型', dataIndex: 'type', width: 84, render: (_, question) => <TypeTag type={question.type} /> },
    {
      title: '题干',
      dataIndex: 'stemHtml',
      render: (_, question) => {
        const images = imageSources(question.stemHtml);
        const text = stripHtml(question.stemHtml).slice(0, 130);
        return (
          <div className="paper-stem-cell">
            <div className="paper-stem-summary">
              {text || (images.length ? '（图片题）' : '')}
              {images.length ? <Pill tone="blue">{images.length} 张图片</Pill> : null}
            </div>
            {images.length ? (
              <div className="paper-stem-thumbs">
                {images.slice(0, 3).map((src, index) => (
                  <Image key={`${src}-${index}`} src={src} alt={`第 ${question.seq} 题图片 ${index + 1}`} width={56} height={42} className="paper-stem-thumb" preview />
                ))}
                {images.length > 3 ? <span className="paper-stem-more">+{images.length - 3}</span> : null}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '答案 / 测试点',
      width: 170,
      render: (_, question) => <span className="question-answer-cell">{answerCellText(question)}</span>,
    },
    {
      title: '分值',
      width: 86,
      render: (_, question) => <span className="text-ui-primary">{scoreText(question.score)}</span>,
    },
    ...(hasActions ? [{
      title: '操作',
      width: 116,
      align: 'right' as const,
      render: (_: unknown, question: QuestionTeacher) => (
        <Space size={2}>
          {onEdit ? <Button type="link" size="small" onClick={() => onEdit(question)}>编辑</Button> : null}
          {onRemove ? <Button type="link" size="small" danger disabled={removeDisabled} onClick={() => onRemove(question)}>删除</Button> : null}
        </Space>
      ),
    }] : []),
  ];

  return (
    <TableSurface>
      <Table
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={questions}
        pagination={false}
        scroll={{ x: sections.length ? 960 : 840 }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} /> }}
      />
    </TableSurface>
  );
}
