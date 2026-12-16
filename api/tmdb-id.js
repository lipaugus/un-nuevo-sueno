const cheerio = require('cheerio');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestSupabase(url, key, query, options) {
  const response = await fetch(`${url}/rest/v1/film_ids${query}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      ...(options.headers || {})
    }
  });
  const responseText = await response.text();
  let data = null;

  if (responseText) {
    try {
      data = JSON.parse(responseText);
    } catch (error) {
      data = null;
    }
  }

  if (!response.ok) {
    const message = data && data.message
      ? data.message
      : `Supabase request failed (${response.status})`;
    const requestError = new Error(message);
    requestError.status = 502;
    throw requestError;
  }

  return data;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Metodo no permitido' });
  }

  const { slugs } = req.body || {};
  if (
    !Array.isArray(slugs) ||
    slugs.length === 0 ||
    slugs.length > 50 ||
    slugs.some((slug) => typeof slug !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(slug))
  ) {
    return res.status(400).json({ error: 'Lista de slugs inválida o requerida' });
  }

  const supabaseUrl = process.env.SUPABASE_API_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_API_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({
      error: 'Configura SUPABASE_API_URL y SUPABASE_API_KEY (o sus alias SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY) en el entorno'
    });
  }

  let baseUrl;
  try {
    const parsedUrl = new URL(supabaseUrl);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost') {
      return res.status(500).json({ error: 'SUPABASE_URL debe usar HTTPS' });
    }
    baseUrl = parsedUrl.origin;
  } catch (error) {
    return res.status(500).json({ error: 'SUPABASE_URL no es una URL válida' });
  }

  try {
    const uniqueSlugs = Array.from(new Set(slugs));
    const queryParams = new URLSearchParams({
      select: 'film_query,tmdb_id,lboxd_title',
      film_query: `in.(${uniqueSlugs.join(',')})`
    });
    const existingRows = await requestSupabase(
      baseUrl,
      supabaseKey,
      `?${queryParams}`,
      { method: 'GET' }
    );

    if (!Array.isArray(existingRows)) {
      throw new Error('Supabase returned an invalid film_ids response');
    }

    const filmsByQuery = new Map(
      existingRows
        .filter((row) => row.film_query && row.tmdb_id)
        .map((row) => [row.film_query, row])
    );
    const missingSlugs = uniqueSlugs.filter((slug) => !filmsByQuery.has(slug));
    const recordsToSave = [];
    const unresolved = [];

    for (let index = 0; index < missingSlugs.length; index++) {
      const slug = missingSlugs[index];
      const response = await fetch(`https://letterboxd.com/film/${slug}/`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });

      if (response.status === 404) {
        unresolved.push({ film_query: slug, reason: 'Letterboxd film page not found' });
      } else if (!response.ok) {
        throw new Error(`Letterboxd request failed for "${slug}" (${response.status})`);
      } else {
        const html = await response.text();
        const $ = cheerio.load(html);
        const tmdbId = $('body').attr('data-tmdb-id') || $('[data-tmdb-id]').first().attr('data-tmdb-id');
        const title = $('meta[name="production:name"]').attr('content');
        const parsedTmdbId = Number.parseInt(tmdbId, 10);

        if (Number.isInteger(parsedTmdbId) && parsedTmdbId > 0 && title) {
          const record = {
            film_query: slug,
            tmdb_id: parsedTmdbId,
            lboxd_title: title.trim()
          };
          recordsToSave.push(record);
          filmsByQuery.set(slug, record);
        } else {
          unresolved.push({ film_query: slug, reason: 'Letterboxd page has no TMDB ID or title' });
        }
      }

      if (index < missingSlugs.length - 1) await sleep(800);
    }

    if (recordsToSave.length > 0) {
      const savedRows = await requestSupabase(
        baseUrl,
        supabaseKey,
        '?on_conflict=film_query',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=representation'
          },
          body: JSON.stringify(recordsToSave)
        }
      );

      if (!Array.isArray(savedRows)) {
        throw new Error('Supabase did not return the saved film_ids rows');
      }
      savedRows.forEach((row) => filmsByQuery.set(row.film_query, row));
    }

    const mapping = uniqueSlugs
      .map((slug) => filmsByQuery.get(slug))
      .filter(Boolean)
      .map((row) => ({
        film_query: row.film_query,
        lboxd_query: row.film_query,
        tmdb_id: row.tmdb_id,
        lboxd_title: row.lboxd_title
      }));

    return res.status(200).json({ mapping, unresolved });
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message });
  }
};
