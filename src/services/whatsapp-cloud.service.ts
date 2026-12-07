import axios from 'axios';
import FormData from 'form-data';
import { createReadStream } from 'fs';
import { injectable } from 'inversify';
import { config } from '../config/config';
import { graphConfig } from '../utilities/whatsapp-inbox.utility';
import { AppError } from '../utilities/errors';

@injectable()
export class WhatsAppCloudService {
  async send(payload: unknown) {
    const graph = graphConfig();
    const response = await axios.post(`${graph.base}/${graph.phoneId}/messages`, payload, {
      headers: graph.headers, timeout: 30000, maxRedirects: 0,
    });
    const id = response.data?.messages?.[0]?.id;
    if (typeof id !== 'string') throw new Error('Provider acceptance could not be confirmed');
    return id;
  }

  async upload(path: string, filename: string, mimeType: string) {
    const graph = graphConfig();
    const form = new FormData();
    form.append('messaging_product', 'whatsapp'); form.append('type', mimeType);
    form.append('file', createReadStream(path), { filename, contentType: mimeType });
    const response = await axios.post(`${graph.base}/${graph.phoneId}/media`, form, {
      headers: { ...graph.headers, ...form.getHeaders() }, timeout: 120000, maxBodyLength: 105000000, maxRedirects: 0,
    });
    if (!response.data?.id) throw new AppError('Media upload was not accepted', 502);
    return String(response.data.id);
  }

  async download(mediaId: string) {
    const graph = graphConfig();
    const { data } = await axios.get(`${graph.base}/${encodeURIComponent(mediaId)}`, { headers: graph.headers, timeout: 15000, maxRedirects: 0 });
    const url = new URL(data.url);
    const permitted = ['lookaside.fbsbx.com', 'graph.facebook.com'].includes(url.hostname) || url.hostname.endsWith('.fbcdn.net');
    if (!permitted || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
      throw new AppError('Invalid Meta media location', 502);
    if (Number(data.file_size) > 100 * 1024 * 1024) throw new AppError('Media exceeds the permitted size', 400);
    return axios.get(url.href, { headers: graph.headers, responseType: 'stream', timeout: 120000, maxRedirects: 0 });
  }

  async templates() {
    if (!/^\d+$/.test(config.whatsapp.businessAccountId)) throw new AppError('Configure WHATSAPP_BUSINESS_ACCOUNT_ID for templates', 503, 'WHATSAPP_WABA_ID_MISSING');
    const graph = graphConfig();
    const items: any[] = []; let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const { data } = await axios.get(`${graph.base}/${config.whatsapp.businessAccountId}/message_templates`, {
        headers: graph.headers, params: { status: 'APPROVED', limit: 100, after, fields: 'name,language,status,category,parameter_format,components' },
        timeout: 15000, maxRedirects: 0,
      });
      items.push(...(Array.isArray(data.data) ? data.data : []));
      if (!data.paging?.next || !data.paging?.cursors?.after) break;
      after = String(data.paging.cursors.after);
    }
    return items.filter(item => item.status === 'APPROVED' && item.category !== 'AUTHENTICATION'
      && !(item.components || []).some((component: any) => !['HEADER', 'BODY', 'FOOTER', 'BUTTONS'].includes(component.type)));
  }
}
