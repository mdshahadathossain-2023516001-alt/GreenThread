"""Reference tables as knowledge-base documents (plan 3, knowledge base).

The emission-factor table (emission_factors + fuel_properties) and the BERC tariff
table (tariff_templates) are written out as Markdown from the database and indexed
as shared documents with doc_type 'reference', so the assistant quotes the same
values the calculations use. Rebuild after any change to those tables:

    services/core/.venv/bin/python scripts/load_kb.py --reference

Nothing here computes a value: every number is printed as stored, with its source
and whether a person has verified it.
"""
from __future__ import annotations

from datetime import date

from langchain_core.documents import Document

from .store import get_embeddings, index_document

FACTORS_TITLE = "Bangladesh emission factors (GreenThread database)"
TARIFFS_TITLE = "BERC tariff table (GreenThread database)"

SOURCE_LABEL = {"grid_electricity": "Grid electricity", "natural_gas": "Natural gas", "diesel": "Diesel", "lpg": "LPG",
                "solar": "On-site solar", "steam": "Steam"}


def _num(x) -> str:
    return "not entered" if x is None else f"{float(x):g}"


def factors_markdown(conn) -> str:
    rows = conn.execute(
        """select country, energy_source::text as energy_source, kg_co2e_per_unit, unit, year, valid_from, source_name,
                  source_url, verified, notes
             from public.emission_factors order by energy_source, unit, valid_from""").fetchall()
    props = conn.execute(
        """select fuel::text as fuel, property, value, unit, source_name, source_url, verified, todo, valid_from
             from public.fuel_properties order by fuel, property, valid_from""").fetchall()
    out = [f"# {FACTORS_TITLE}",
           f"Generated from the emission_factors and fuel_properties tables on {date.today().isoformat()}. "
           "These are the values GreenThread's calculations use. Unverified values have not yet been checked "
           "against their cited source by a person."]
    groups: dict[str, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["energy_source"], []).append(r)
    for es, items in groups.items():
        heading = SOURCE_LABEL.get(es, es.replace("_", " ").capitalize())
        topic_word = "grid electricity emission factor" if es == "grid_electricity" else "fuel emission factor"
        out.append(f"## {heading}")
        for r in items:
            per = "kg CO2e per " + r["unit"]
            line = (f"- {heading} ({r['country']}), {topic_word}: {_num(r['kg_co2e_per_unit'])} {per}, "
                    f"valid from {r['valid_from']}, year {r['year']}. Source: {r['source_name']}"
                    + (f" ({r['source_url']})" if r["source_url"] else "") + ". "
                    + ("Verified." if r["verified"] else "Not yet verified."))
            if r["notes"]:
                line += f" Note: {r['notes']}"
            out.append(line)
    if props:
        out.append("## Fuel properties (calorific values and densities)")
        for p in props:
            name = {"ncv": "net calorific value (NCV)", "density": "density",
                    "volumetric_ncv": "volumetric net calorific value"}.get(p["property"], p["property"])
            line = (f"- {SOURCE_LABEL.get(p['fuel'], p['fuel'])} {name}: {_num(p['value'])} {p['unit']}, valid from "
                    f"{p['valid_from']}. Source: {p['source_name']}" + (f" ({p['source_url']})" if p["source_url"] else "")
                    + ". " + ("Verified." if p["verified"] else "Not yet verified."))
            if p["todo"]:
                line += f" To do: {p['todo']}"
            out.append(line)
    return "\n".join(out)


def tariffs_markdown(conn) -> str | None:
    rows = conn.execute(
        """select name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate, demand_charge, effective_from, source_url
             from public.tariff_templates order by customer_class, effective_from""").fetchall()
    if not rows:
        return None                      # no tariff has been entered from a BERC order yet
    out = [f"# {TARIFFS_TITLE}",
           f"Generated from the tariff_templates table on {date.today().isoformat()}. Each row was entered from the "
           "cited BERC tariff order. Factories pick a template and can override it."]
    for r in rows:
        out.append(f"## {r['name']} ({r['customer_class']}), effective {r['effective_from']}")
        out.append(f"- Peak hours {r['peak_start']:%H:%M} to {r['peak_end']:%H:%M}: {_num(r['peak_rate'])} BDT per kWh. "
                   f"Off-peak: {_num(r['offpeak_rate'])} BDT per kWh. Demand charge: {_num(r['demand_charge'])} BDT per kW "
                   f"per month. Source: {r['source_url']}.")
    return "\n".join(out)


def refresh(conn, embeddings=None) -> list[dict]:
    """Rebuild both reference documents (service connection). Old reference
    documents are replaced in place, so their ids stay stable."""
    embeddings = embeddings or get_embeddings()
    results = []
    docs = [(FACTORS_TITLE, ["electricity_factor", "fuel_factor"], factors_markdown(conn), "GreenThread emission_factors"),
            (TARIFFS_TITLE, ["tariff"], tariffs_markdown(conn), "GreenThread tariff_templates")]
    for title, topics, text, source in docs:
        existing = conn.execute("select id::text as id from public.kb_documents where factory_id is null and title = %s "
                                "and doc_type = 'reference'", (title,)).fetchone()
        if text is None:
            if existing:
                conn.execute("delete from public.kb_documents where id = %s", (existing["id"],))
            results.append({"title": title, "status": "skipped", "reason": "table is empty"})
            continue
        out = index_document(conn, factory_id=None, title=title, doc_type="reference", language="en", source_url=None,
                             docs=[Document(page_content=text, metadata={})], storage_path=None, uploaded_by=None,
                             embeddings=embeddings, topics=topics, source=source, year=date.today().year,
                             document_id=existing["id"] if existing else None)
        results.append({"title": title, **out})
    return results
