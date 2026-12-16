module.exports = async (req, res) => {
  const { endpoint, tmdb_id } = req.query;
  const token = process.env.TMDB_TOKEN;

  if (!token) {
    return res.status(500).json({ error: 'TMDB_TOKEN no configurado en entorno' });
  }

  let targetUrl;

  if (endpoint === 'countries') {
    targetUrl = 'https://api.themoviedb.org/3/configuration/countries?language=es-MX';
  } else if (endpoint === 'movie') {
    if (typeof tmdb_id !== 'string' || !/^\d+$/.test(tmdb_id)) {
      return res.status(400).json({ error: 'tmdb_id inválido o requerido' });
    }
    targetUrl = `https://api.themoviedb.org/3/movie/${tmdb_id}?append_to_response=release_dates%2Cwatch%2Fproviders&language=es-MX`;
  } else if (endpoint === 'providers' && /^\d+$/.test(tmdb_id || '')) {
    targetUrl = `https://api.themoviedb.org/3/movie/${tmdb_id}/watch/providers`;
  } else if (endpoint === 'details' && /^\d+$/.test(tmdb_id || '')) {
    targetUrl = `https://api.themoviedb.org/3/movie/${tmdb_id}?language=es-MX`;
  } else if (endpoint === 'release_dates' && /^\d+$/.test(tmdb_id || '')) {
    targetUrl = `https://api.themoviedb.org/3/movie/${tmdb_id}/release_dates`;
  } else {
    return res.status(400).json({ error: 'Endpoint o tmdb_id inválido' });
  }

  try {
    const response = await fetch(targetUrl, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json;charset=utf-8'
      }
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({
        error: data.status_message || `TMDB respondió ${response.status}`,
        status_code: data.status_code
      });
    }
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};