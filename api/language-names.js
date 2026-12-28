const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const csv = await fs.readFile(path.join(process.cwd(), 'data', 'language_isos.csv'), 'utf8');
    const rows = parseCsv(csv);
    const [headers, ...languageRows] = rows;
    const spanishNameIndex = headers.indexOf('spanish_name');
    const codeIndex = headers.indexOf('two_letters');

    if (spanishNameIndex === -1 || codeIndex === -1) {
      throw new Error('Faltan las columnas spanish_name o two_letters');
    }

    const names = new Map();
    languageRows.forEach((row) => {
      const name = row[spanishNameIndex];
      const code = row[codeIndex];
      if (!name || !/^[a-z]{2}$/.test(code || '') || names.has(code)) {
        throw new Error(`Fila de idioma inválida para el código ${code || '(vacío)'}`);
      }
      names.set(code, name);
    });

    const specialNames = {
      cn: names.get('zh') || 'Chino',
      sh: 'Serbocroata',
      xx: 'Sin contenido lingüístico',
      zxx: 'Sin contenido lingüístico'
    };
    Object.entries(specialNames).forEach(([code, name]) => {
      if (!names.has(code)) names.set(code, name);
    });

    if (names.size === 0) throw new Error('El archivo no contiene idiomas');
    return res.status(200).json(
      Array.from(names, ([two_letters, spanish_name]) => ({ two_letters, spanish_name }))
    );
  } catch (error) {
    return res.status(500).json({ error: `No se pudieron cargar los nombres de idiomas: ${error.message}` });
  }
};

function parseCsv(input) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && input[index + 1] === '\n') index++;
      row.push(field);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error('El archivo CSV contiene un campo sin cerrar');
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((values, index) => index === 0 ? values.map((value) => value.trim()) : values);
}
