import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Elimina comprobantes y recibos con más de 18 meses. La invoca pg_cron cada
// mes; los registros de payments (montos, fechas, folios) se conservan.
const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

Deno.serve(async (req) => {
  const { data: secret, error: secretError } = await supabaseAdmin.rpc('get_moderation_webhook_secret');
  if (secretError || !secret || req.headers.get('x-webhook-secret') !== secret) {
    return new Response('Unauthorized', { status: 401 });
  }

  const { data: files, error } = await supabaseAdmin.rpc('fn_archivos_vencidos');
  if (error) {
    console.error('fn_archivos_vencidos', error);
    return new Response('Error', { status: 500 });
  }

  let removed = 0;
  for (const bucket of ['comprobantes', 'recibos']) {
    const names = (files ?? [])
      .filter((f: { bucket: string }) => f.bucket === bucket)
      .map((f: { archivo: string }) => f.archivo);
    for (let i = 0; i < names.length; i += 100) {
      const batch = names.slice(i, i + 100);
      const { error: rmError } = await supabaseAdmin.storage.from(bucket).remove(batch);
      if (rmError) {
        console.error('remove', bucket, rmError);
        continue;
      }
      const { error: urlError } = await supabaseAdmin.rpc('fn_quitar_urls_archivos', { p_bucket: bucket, p_archivos: batch });
      if (urlError) console.error('fn_quitar_urls_archivos', urlError);
      removed += batch.length;
    }
  }
  return Response.json({ removed });
});
