// Adapted from SillyTavern src/endpoints/search.js (AGPL-3.0).
// Transcript extraction derived upstream from Kakulukian/youtube-transcript (MIT).
import { decode } from 'html-entities';

const headers = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.5' };
export async function youtubeTranscript(id: string, lang = ''): Promise<{ html: string; transcript: string }> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) throw new Error('Invalid YouTube video ID');
  const response = await fetch(`https://www.youtube.com/watch?v=${id}`, { headers, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Video request failed'); const html = await response.text();
  const parts = html.split('"captions":');
  if (parts.length <= 1) throw new Error(html.includes('class="g-recaptcha"') ? 'Too many requests' : 'Transcript not available');
  let captions: any;
  try { captions = JSON.parse(parts[1].split(',"videoDetails')[0].replace('\n', '')).playerCaptionsTracklistRenderer; } catch { throw new Error('Transcript disabled'); }
  const tracks = captions?.captionTracks; const track = lang ? tracks?.find((t: any) => t.languageCode === lang) : tracks?.[0];
  if (!track?.baseUrl) throw new Error('Transcript not available in this language');
  const source = new URL(track.baseUrl); if (!source.hostname.endsWith('.youtube.com') && source.hostname !== 'youtube.com') throw new Error('Invalid caption URL');
  const xml = await fetch(source, { headers: { ...headers, ...(lang ? { 'Accept-Language': lang } : {}) }, signal: AbortSignal.timeout(30000) });
  if (!xml.ok) throw new Error('Transcript request failed'); const text = await xml.text();
  const transcript = [...text.matchAll(/<text start="([^"]*)" dur="([^"]*)">([^<]*)<\/text>/g)].map(match => decode(decode(match[3]))).join(' ');
  return { html, transcript };
}
