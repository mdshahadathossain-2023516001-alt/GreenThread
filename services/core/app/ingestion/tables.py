"""Uploaded tables: CSV or Excel (.xlsx) into one DataFrame of strings, so meter
readings and production logs share the same column-mapping step."""
from __future__ import annotations

import io
from datetime import date, datetime, time

import pandas as pd

XLSX_MAGIC = b"PK\x03\x04"
MAX_ROWS = 2_000_000


def kind_of(data: bytes, filename: str | None = None) -> str:
    if data[:4] == XLSX_MAGIC or (filename or "").lower().endswith(".xlsx"):
        return "xlsx"
    return "csv"


def _cell(v) -> str | None:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    if isinstance(v, datetime):
        return v.isoformat(sep=" ")
    if isinstance(v, (date, time)):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def read_table(data: bytes, filename: str | None = None, sheet: str | int = 0) -> pd.DataFrame:
    """All cells as strings (None for blanks); the first row is the header."""
    if kind_of(data, filename) == "xlsx":
        try:
            from openpyxl import load_workbook

            wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
            ws = wb[sheet] if isinstance(sheet, str) else wb.worksheets[sheet]
            rows = ws.iter_rows(values_only=True)
            header = [(_cell(h) or f"column_{i + 1}") for i, h in enumerate(next(rows, ()))]
            body = []
            for r in rows:
                vals = [_cell(v) for v in r[:len(header)]]
                if any(v not in (None, "") for v in vals):
                    body.append(vals + [None] * (len(header) - len(vals)))
                if len(body) > MAX_ROWS:
                    raise ValueError(f"more than {MAX_ROWS} rows")
            wb.close()
        except ValueError:
            raise
        except Exception as e:  # noqa: BLE001 - corrupt or password-protected workbook
            raise ValueError(f"could not read the Excel file: {e}") from e
        return pd.DataFrame(body, columns=header, dtype=object)
    try:
        return pd.read_csv(io.BytesIO(data), dtype=str, skipinitialspace=True, keep_default_na=False).replace("", None)
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"could not parse CSV: {e}") from e


def preview(data: bytes, filename: str | None = None, rows: int = 10) -> dict:
    df = read_table(data, filename)
    return {"kind": kind_of(data, filename), "columns": list(df.columns), "row_count": int(len(df)),
            "rows": df.head(rows).where(df.head(rows).notna(), None).values.tolist()}
