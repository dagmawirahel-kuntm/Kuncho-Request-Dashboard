import { supabase } from '@/lib/supabase'
import type { AttachmentCategory } from '@/types/database'

/** Files a document in the client's private folder and lists it on their page. Returns what went wrong, or null. */
export async function fileClientDocument(clientId: string, file: File, category: AttachmentCategory, extra: { notes?: string | null; sale_id?: string | null } = {}): Promise<string | null> {
  const path = `${clientId}/${category}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
  const { error: up } = await supabase.storage.from('client-documents').upload(path, file, { upsert: false })
  if (up) return `Upload failed: ${up.message}`
  const { error } = await supabase.from('client_attachments').insert([{
    client_id: clientId, file_name: file.name, file_path: path, file_size: file.size, mime_type: file.type || null, category, ...extra,
  }])
  return error?.message ?? null
}
