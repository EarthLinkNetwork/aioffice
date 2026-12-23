// 業務ルールの 1 ファイルの形（rule-format.mjs）と、中身の hash。照合・保存・スマホの送り手はここから読む。
import { createHash } from 'node:crypto';

export * from './rule-format.mjs';
export const sha256 = text => (text == null ? null : createHash('sha256').update(text, 'utf8').digest('hex'));
