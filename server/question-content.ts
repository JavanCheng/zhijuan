import { z } from 'zod';

export const QUESTION_TYPES = ['single', 'multiple', 'truefalse', 'fill', 'short', 'code'] as const;

const codeSpecSchema = z.object({
  languages: z.array(z.string()).min(1),
  starterCode: z.string().default(''),
  timeLimitMs: z.number().int().positive().default(2000),
  memoryLimitMb: z.number().int().positive().default(256),
});

const testCaseSchema = z.object({
  stdin: z.string().default(''),
  expectedStdout: z.string().default(''),
  score: z.number().min(0),
  visible: z.boolean().default(false),
});

const sectionSchema = z.object({
  index: z.number().int().min(0),
  key: z.string(),
  title: z.string(),
  score: z.number().nullable().optional(),
  html: z.string().default(''),
});

export const optionImageUrlSchema = z.string().regex(/^\/api\/media\/[a-f0-9]{32}\.(?:png|jpg|gif|webp|bmp)$/);
export const optionImagesSchema = z.array(optionImageUrlSchema).max(8);

export const questionSchema = z.object({
  type: z.enum(QUESTION_TYPES),
  stemHtml: z.string(),
  score: z.number().positive(),
  options: z.array(z.object({ key: z.string(), text: z.string(), images: optionImagesSchema.optional() })).default([]),
  answer: z.any(),
  explanationHtml: z.string().nullable().optional(),
  codeSpec: codeSpecSchema.nullable().optional(),
  testCases: z.array(testCaseSchema).default([]),
  sectionIndex: z.number().int().min(0).nullable().optional(),
  needsManual: z.boolean().optional(),
});

export const questionsPayloadSchema = z.object({
  questions: z.array(questionSchema).min(1),
  sections: z.array(sectionSchema).default([]),
});
