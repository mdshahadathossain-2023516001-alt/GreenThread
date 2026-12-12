# Task prompts (plan 3, phase I)

One prompt per AI task, each with the cheapest model that does it well and a JSON
schema for its output. Language models only read documents and write
explanations; every calculation is done in Python or SQL.

| Prompt | Model (env override) | Output schema | Checked in Python after the call |
|---|---|---|---|
| `bill_extraction.md` | Claude Haiku 5.5 (`BILL_MODEL`) | `bill_extraction.schema.json` | plausibility; for electricity, units x the factory's tariff within 15% of the billed amount, else human review |
| `passport_writer.md` | Claude Sonnet 5.5 (`PASSPORT_MODEL`) | `passport_writer.schema.json` | every number in the text is in the payload and every `source_ref` points at a payload figure; otherwise rejected and regenerated (3 attempts at most) |
| `standards_qa.md` | Claude Sonnet 5.5 (`STANDARDS_MODEL`) | `standards_qa.schema.json` | citations name passages that were sent; numbers come from the passages |

Topic classification uses Haiku (`TOPIC_MODEL`) with a small inline prompt
(`app/assistant/topics.py`).

Each response is validated with Pydantic (`app/ai/schemas.py`) and retried once on
failure. The `.schema.json` files are what is sent as `output_config.format`; a
test checks they match the Pydantic models. System prompts, the few-shot examples
and the emission-factor table are marked for prompt caching (`cache_control`).

## Few-shot bill examples

`examples/` holds three bills, DESCO (electricity), Titas (gas) and REB
(electricity, rural PBS), each with the output it should give. Account numbers
are masked to the last four digits.

TODO: these are synthetic layouts written for this repo; no real bill was
available. Replace them with redacted copies of real DESCO, Titas and REB bills
(account numbers, names and addresses masked) when the pilot factories share them.
A test checks that no example contains an unmasked account number.
