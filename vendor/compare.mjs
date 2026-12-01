function indexRows(table, keyIndex, side) {
  const indexed = new Map();
  for (const [index, row] of table.rows.entries()) {
    const value = row[keyIndex];
    if (value.trim() === '') {
      throw new Error(`${side} data row ${index + 1} has a blank key.`);
    }
    if (indexed.has(value)) {
      throw new Error(`${side} data row ${index + 1} repeats an earlier key.`);
    }
    indexed.set(value, row);
  }
  return indexed;
}

export function compareCSV(before, after, key) {
  const afterColumns = new Map(after.headers.map((name, index) => [name, index]));
  if (before.headers.length !== after.headers.length ||
      before.headers.some(name => !afterColumns.has(name))) {
    throw new Error('The CSV files must have the same column names.');
  }

  const keyIndex = before.headers.indexOf(key);
  if (keyIndex < 0) {
    throw new Error('Choose a key column present in both files.');
  }

  const beforeRows = indexRows(before, keyIndex, 'Before');
  const afterRows = indexRows(after, afterColumns.get(key), 'After');
  const columns = before.headers.map((name, index) => ({
    name,
    before: index,
    after: afterColumns.get(name),
  }));
  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  const rows = [];

  for (const [value, current] of afterRows) {
    const previous = beforeRows.get(value);
    if (!previous) {
      counts.added += 1;
      rows.push({ key: value, status: 'added', changes: [] });
      continue;
    }

    const changes = [];
    for (const column of columns) {
      const oldValue = previous[column.before];
      const newValue = current[column.after];
      if (oldValue !== newValue) {
        changes.push({ column: column.name, before: oldValue, after: newValue });
      }
    }
    const status = changes.length ? 'modified' : 'unchanged';
    counts[status] += 1;
    rows.push({ key: value, status, changes });
  }

  for (const value of beforeRows.keys()) {
    if (!afterRows.has(value)) {
      counts.removed += 1;
      rows.push({ key: value, status: 'removed', changes: [] });
    }
  }

  return { counts, rows };
}
