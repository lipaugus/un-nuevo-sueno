const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const csv = await fs.readFile(path.join(process.cwd(), 'data', 'country_isos.csv'), 'utf8');
    const rows = parseCsv(csv);
    const [headers, ...countryRows] = rows;
    const spanishNameIndex = headers.indexOf('spanish_name');
    const codeIndex = headers.indexOf('alfa_2');

    if (spanishNameIndex === -1 || codeIndex === -1) {
      throw new Error('Faltan las columnas spanish_name o alfa_2');
    }

    const countries = countryRows.map((row) => {
      const name = row[spanishNameIndex];
      const code = row[codeIndex];
      if (!name || !/^[A-Z]{2}$/.test(code || '')) {
        throw new Error(`Fila de país inválida para el código ${code || '(vacío)'}`);
      }
      return { iso_3166_1: code, name };
    });

    if (countries.length === 0) {
      throw new Error('El archivo no contiene países');
    }
    return res.status(200).json(countries);
  } catch (error) {
    return res.status(500).json({ error: `No se pudieron cargar los nombres de países: ${error.message}` });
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
  return rows;
}
