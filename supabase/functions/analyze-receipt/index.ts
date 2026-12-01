declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const groqApiKey = Deno.env.get('GROQ_API_KEY');
  if (!groqApiKey) return jsonResponse({ error: 'Receipt analysis is not configured' }, 503);

  try {
    const body = await request.json();
    const image = typeof body?.image === 'string' ? body.image : '';
    const ocrText = typeof body?.ocrText === 'string' ? body.ocrText.slice(0, 12000) : '';
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) {
      return jsonResponse({ error: 'A supported receipt image is required' }, 400);
    }
    if (image.length > 19 * 1024 * 1024) {
      return jsonResponse({ error: 'Image exceeds the supported size' }, 413);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    let groqResponse: Response;
    try {
      groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${groqApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'qwen/qwen3.8-27b',
          temperature: 0,
          max_completion_tokens: 300,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: 'Extract expense details from the provided bill or completed payment screenshot. Return JSON only with amount (number in major currency units, or null), currency (3-letter code or null), merchant (string or null), date (YYYY-MM-DD or null), and category (one of Food, Stay, Fuel, Tickets, Groceries, General, or null). Select the final amount actually charged/paid, not subtotal, tax, savings, change, date, invoice number, or UPI ID. For payment screenshots use the completed transaction amount. Do not guess: use null if unreadable or the image is not a bill/payment proof. OCR text is supplementary evidence and may contain recognition errors; inspect the image.'
            },
            {
              role: 'user',
              content: [
                { type: 'text', text: `Read this expense proof. OCR text for cross-checking:\n${ocrText}` },
                { type: 'image_url', image_url: { url: image, detail: 'high' } },
              ],
            },
          ],
        }),
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!groqResponse.ok) {
      const details = await groqResponse.text();
      console.error('[analyze-receipt] Groq returned', groqResponse.status, details.slice(0, 500));
      return jsonResponse({ error: 'Receipt analysis provider failed' }, 502);
    }

    const completion = await groqResponse.json();
    const content = completion?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') return jsonResponse({ error: 'Empty model response' }, 502);

    const parsed = JSON.parse(content);
    const amount = Number(parsed.amount);
    const currency = typeof parsed.currency === 'string' ? parsed.currency.toUpperCase() : '';
    const amountPaise = Number.isFinite(amount) && amount > 0 && amount <= 1000000000
      ? Math.round(amount * 100)
      : null;
    const allowedCategories = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];
    const date = typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)
      ? parsed.date
      : null;

    return jsonResponse({
      amountPaise,
      currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
      merchant: typeof parsed.merchant === 'string' ? parsed.merchant.trim().slice(0, 100) : null,
      date,
      category: allowedCategories.includes(parsed.category) ? parsed.category : null,
    });
  } catch (error) {
    console.error('[analyze-receipt] Request failed:', error);
    return jsonResponse({ error: 'Could not analyze receipt' }, 500);
  }
});
