import type { Video } from './types';

export function driveId(url: string): string | null {
  const match = url.match(
    /(?:drive|docs)\.google\.com\/(?:file\/d\/|open\?id=|document\/d\/)([\w-]+)/,
  );
  return match?.[1] ?? null;
}

export function youtubeId(url: string): string | null {
  const match = url.match(
    /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/,
  );
  return match?.[1] ?? null;
}

export function drivePreviewUrl(url: string): string | null {
  const id = driveId(url);
  return id ? `https://drive.google.com/file/d/${id}/preview` : null;
}

export function videoKind(url: string): Video['kind'] {
  if (driveId(url)) return 'drive';
  if (youtubeId(url)) return 'youtube';
  return 'url';
}

export function videoTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const tail = parsed.pathname.split('/').filter(Boolean).pop();
    return tail && !tail.startsWith('d') ? decodeURIComponent(tail) : parsed.hostname;
  } catch {
    return url;
  }
}

export function parseVideoLines(value: string): Video[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [first, second] = line.split('|').map((part) => part.trim());
      const url = second || first;
      return {
        title: second ? first : videoTitle(url),
        src: url,
        kind: videoKind(url),
      };
    });
}

export function videosText(videos: Video[]): string {
  return videos.map((video) => `${video.title} | ${video.src}`).join('\n');
}
