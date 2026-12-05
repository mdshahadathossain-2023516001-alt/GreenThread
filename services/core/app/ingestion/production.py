"""Production logs from CSV or Excel: date, line, shift, pieces (batch size),
machine/line-hours and the order they ran, with the same column mapping as meter files."""
from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from .tables import read_table


class ProductionMapping(BaseModel):
    date_column: str
    line_column: str                       # line name or id
    pieces_column: str
    machine_hours_column: str
    shift_column: str | None = None        # A, B or C; default A
    order_column: str | None = None        # PO number or order id
    date_format: str | None = Field(default=None, max_length=64)


@dataclass
class ProductionResult:
    accepted: int = 0
    rejected: int = 0
    errors: list[dict] = field(default_factory=list)

    def reject(self, reason: str, row: int, **extra):
        self.rejected += 1
        if len(self.errors) < 200:
            self.errors.append({"row": row, "reason": reason, **extra})


def ingest_production(conn, factory_id: str, data: bytes, mapping: ProductionMapping, filename: str | None = None,
                      user_id: str | None = None) -> ProductionResult:
    df = read_table(data, filename)
    cols = [mapping.date_column, mapping.line_column, mapping.pieces_column, mapping.machine_hours_column,
            mapping.shift_column, mapping.order_column]
    for c in cols:
        if c and c not in df.columns:
            raise ValueError(f"column '{c}' not found; columns are {list(df.columns)}")
    with conn.cursor(row_factory=dict_row) as cur:
        lines = cur.execute("select id::text, lower(name) as name from public.lines where factory_id = %s", (factory_id,)).fetchall()
        orders = cur.execute("select id::text, lower(po_number) as po from public.orders where factory_id = %s", (factory_id,)).fetchall()
    line_of = {l["id"]: l["id"] for l in lines} | {l["name"]: l["id"] for l in lines}
    order_of = {o["id"]: o["id"] for o in orders} | {o["po"]: o["id"] for o in orders}

    dates = pd.to_datetime(df[mapping.date_column], format=mapping.date_format, errors="coerce").dt.date
    pieces = pd.to_numeric(df[mapping.pieces_column].astype(str).str.replace(",", "", regex=False), errors="coerce")
    hours = pd.to_numeric(df[mapping.machine_hours_column].astype(str).str.replace(",", "", regex=False), errors="coerce")
    result = ProductionResult()
    rows = []
    for i in range(len(df)):
        n = i + 2
        line = line_of.get(str(df[mapping.line_column].iloc[i] or "").strip().lower()) \
            or line_of.get(str(df[mapping.line_column].iloc[i] or "").strip())
        if not line:
            result.reject("unknown_line", n, value=df[mapping.line_column].iloc[i])
            continue
        if pd.isna(dates.iloc[i]) or pd.isna(pieces.iloc[i]) or pd.isna(hours.iloc[i]):
            result.reject("unparseable_row", n)
            continue
        if pieces.iloc[i] < 0 or hours.iloc[i] < 0 or hours.iloc[i] > 24 * 200:
            result.reject("out_of_range", n)
            continue
        shift = str(df[mapping.shift_column].iloc[i] or "A").strip().upper() if mapping.shift_column else "A"
        if shift not in ("A", "B", "C"):
            result.reject("unknown_shift", n, value=shift)
            continue
        order = None
        if mapping.order_column and df[mapping.order_column].iloc[i]:
            key = str(df[mapping.order_column].iloc[i]).strip()
            order = order_of.get(key) or order_of.get(key.lower())
            if not order:
                result.reject("unknown_order", n, value=key)
                continue
        rows.append((factory_id, line, dates.iloc[i], shift, int(round(pieces.iloc[i])), float(hours.iloc[i]), order, user_id))
    if rows:
        with conn.cursor() as cur:
            cur.executemany(
                """insert into public.production_logs (factory_id, line_id, date, shift, pieces, machine_hours, order_id, created_by)
                   values (%s, %s, %s, %s, %s, %s, %s, %s)
                   on conflict (line_id, date, shift) do update
                     set pieces = excluded.pieces, machine_hours = excluded.machine_hours, order_id = excluded.order_id""", rows)
        result.accepted = len(rows)
    return result
