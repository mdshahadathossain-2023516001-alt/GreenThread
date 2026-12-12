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
        """select name, coalesce(class_code, customer_class) as class_code, voltage_level, min_load_kw, max_load_kw, peak_start,
                  peak_end, flat_rate, peak_rate, offpeak_rate, demand_charge, demand_basis, effective_from,
                  coalesce(source_reference, source_url) as source
             from public.tariff_templates order by effective_from, min_load_kw nulls last, class_code""").fetchall()
    if not rows:
        return None                      # no tariff has been entered from a BERC order yet
    basis = {"sanctioned_load": "on the sanctioned load (moving load does not change it)",
             "max_of_recorded_and_80pct_sanctioned": "on the higher of the recorded peak and 80% of the sanctioned load"}
    out = [f"# {TARIFFS_TITLE}",
           f"Generated from the tariff_templates table on {date.today().isoformat()}. Each row was entered from the "
           "cited BERC tariff notification. Rates are in BDT per kWh; the demand charge is in BDT per kW per month. "
           "Factories are billed time-of-use (peak and off-peak rates) or flat."]
    for r in rows:
        load = f"{_num(r['min_load_kw'])} to {_num(r['max_load_kw'])} kW" if r["max_load_kw"] is not None else \
            f"above {_num(r['min_load_kw'])} kW"
        out.append(f"## {r['class_code']} ({r['voltage_level'] or 'voltage not entered'}, {load}), effective {r['effective_from']}")
        out.append(f"- {r['name']}. Flat rate: {_num(r['flat_rate'])} BDT per kWh. Off-peak ({r['peak_end']:%H:%M} to "
                   f"{r['peak_start']:%H:%M}): {_num(r['offpeak_rate'])} BDT per kWh. Peak ({r['peak_start']:%H:%M} to "
                   f"{r['peak_end']:%H:%M}): {_num(r['peak_rate'])} BDT per kWh. Demand charge: {_num(r['demand_charge'])} "
                   f"BDT per kW per month, {basis.get(r['demand_basis'], r['demand_basis'])}. Source: {r['source']}.")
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
