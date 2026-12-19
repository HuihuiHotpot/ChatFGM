import { parseCsv } from './csv';

self.onmessage = ({ data }: MessageEvent<string>) => {
  self.postMessage(parseCsv(data));
};
