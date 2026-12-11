// "Add your business": turns uploaded files into text the AI can read. The browser sends
// each file as base64 in JSON (no multipart parser needed, and it works the same on Vercel).
//   PDF        unpdf (text layer only; scanned PDFs without text come back empty)
//   DOCX       mammoth
//   TXT/MD/CSV as UTF-8 text
//   audio      OpenAI speech-to-text (recordings of real calls)
import OpenAI, { toFile } from 'openai';
import { BUSINESS_TRANSCRIBE_MODEL, assertApiKey } from '../env.js';
import { LIMITS } from '../businesses.js';

export const EXTRACT_LIMIT = {
  maxFiles: 10,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
};

export type ExtractedFile = { name: string; kind: 'pdf' | 'docx' | 'text' | 'audio'; text: string; truncated: boolean };
export type ExtractFailure = { name: string; error: string };

const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'mp4', 'ogg', 'oga', 'webm', 'mpeg', 'mpga', 'flac', 'aac'];
const TEXT_EXT = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'text'];

function kindOf(name: string, mime: string): ExtractedFile['kind'] | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (AUDIO_EXT.includes(ext) || mime.startsWith('audio/')) return 'audio';
  if (TEXT_EXT.includes(ext) || mime.startsWith('text/')) return 'text';
  return null;
}

let openai: OpenAI | null = null;
const client = () => {
  assertApiKey();
  return (openai ??= new OpenAI());
};

async function pdfText(buf: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

async function docxText(buf: Buffer): Promise<string> {
  const mammoth = await import('mammoth');
  const { value } = await (mammoth.default ?? mammoth).extractRawText({ buffer: buf });
  return value;
}

async function audioText(buf: Buffer, name: string, language: 'ar' | 'en'): Promise<string> {
  const result = await client().audio.transcriptions.create({
    model: BUSINESS_TRANSCRIBE_MODEL,
    file: await toFile(buf, name),
    language,
  });
  return result.text ?? '';
}

/** Text of each file, in order. Files that can't be read come back in `failed`. */
export async function extractFiles(
  files: { name: string; mime: string; data: Buffer }[],
  language: 'ar' | 'en',
): Promise<{ files: ExtractedFile[]; failed: ExtractFailure[] }> {
  const out: ExtractedFile[] = [];
  const failed: ExtractFailure[] = [];
  for (const f of files) {
    const kind = kindOf(f.name, f.mime);
    if (!kind) {
      failed.push({ name: f.name, error: 'unsupported_type' });
      continue;
    }
    try {
      let text =
        kind === 'pdf'
          ? await pdfText(f.data)
          : kind === 'docx'
            ? await docxText(f.data)
            : kind === 'audio'
              ? await audioText(f.data, f.name, language)
              : f.data.toString('utf8');
      text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) {
        failed.push({ name: f.name, error: kind === 'pdf' ? 'no_text_in_pdf' : 'empty' });
        continue;
      }
      const truncated = text.length > LIMITS.docText;
      out.push({ name: f.name, kind, text: truncated ? text.slice(0, LIMITS.docText) : text, truncated });
    } catch (err) {
      console.error(`Failed to read ${kind} file:`, err);
      failed.push({ name: f.name, error: kind === 'audio' ? 'transcription_failed' : 'unreadable' });
    }
  }
  return { files: out, failed };
}
