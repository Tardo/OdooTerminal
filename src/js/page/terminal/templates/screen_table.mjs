// @flow strict
// Copyright  Alexandre Díaz <dev@redneboa.es>
// License MIT (https://opensource.org/license/mit).

export default function (
  columns: $ReadOnlyArray<string>,
  rows: $ReadOnlyArray<$ReadOnlyArray<string>>,
  cls?: string,
  row_cls?: $ReadOnlyArray<string>,
): string {
  return (
    `<table class='print-table ${cls || ''}'>` +
    '<thead>' +
    '<tr>' +
    `<th>${[...new Set(columns)].join('</th><th>')}</th>` +
    '</tr>' +
    '</thead>' +
    '<tbody>' +
    rows.map((cells, i) => `<tr class='${row_cls?.[i] ?? ''}'><td>${cells.join('</td><td>')}</td></tr>`).join('') +
    '</tbody>' +
    '</table>'
  );
}
