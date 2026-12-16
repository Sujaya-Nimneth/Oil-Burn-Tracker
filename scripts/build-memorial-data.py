#!/usr/bin/env python3
"""
Builds the memorial dataset (schemaVersion 2) and casualty anchors sidecar from
upstream humanitarian registries without synthesizing individual biographies or
demographics.

Outputs:
1. public/memorial-data.json
   - individualRecords: Gaza individual records from Tech for Palestine
     [opaque_id, age, sex, region_index, list_date, date_type]
     (age=-1 if unknown; sex: 0=male, 1=female, -1=unknown; date_type='list_update' or '')
   - aggregates: Regional aggregate counts (West Bank, Lebanon, Israel) with
     coverage dates, sources, and validated cumulative observation series.

2. public/casualty-anchors.json
   - Per-region documented cumulative observations + coverage metadata consumed
     by the client casualty ledger (src/features/timeline/lib/casualty-ledger.ts).
"""

import csv
import hashlib
import json
import os
import re
import shutil
import urllib.request
from datetime import datetime, timezone

FETCH_TIMEOUT_SECS = 30
MIN_GAZA_RECORDS = 50000
MIN_WEST_BANK_RECORDS = 500
MIN_TOTAL_RECORDS = 60000
MAX_DROP_RATIO = 0.10

OUT_PATH = os.path.join(os.path.dirname(__file__), '..', 'public', 'memorial-data.json')
ANCHORS_PATH = os.path.join(os.path.dirname(__file__), '..', 'public', 'casualty-anchors.json')

ISO_DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
OPAQUE_ID_RE = re.compile(r'^[a-z_]+:[0-9a-f]{12}$')

# MoH list update -> list cutoff date (report/list update date, not date of death)
UPDATE_TO_DATE = {
    '1': '2023-10-24',
    '2': '2024-01-05',
    '3': '2024-03-29',
    '4': '2024-04-30',
    '5': '2024-06-30',
    '6': '2024-08-31',
    '7': '2024-10-07',
    '8': '2025-03-23',
    '9': '2025-06-15',
}

REGIONS = ['Gaza', 'West Bank', 'Lebanon', 'Israel']

SOURCES = {
    'gaza': 'Tech for Palestine / Gaza Ministry of Health',
    'west_bank': 'Tech for Palestine / OCHA',
    'lebanon': 'Lebanese Ministry of Health',
    'israel': 'Israeli Government / Emergency Services',
}

AGGREGATE_NOTE = (
    'Regional aggregate count from humanitarian reporting. '
    'Individual-level age, sex, and per-person dates are not published for this region.'
)

# Explicit source-metadata observations for aggregate-only theaters
LEBANON_SOURCE_OBSERVATIONS = [
    {'date': '2024-11-27', 'killed': 3961, 'sourceType': 'official'},
    {'date': '2025-12-31', 'killed': 4047, 'sourceType': 'official'},
]

ISRAEL_SOURCE_OBSERVATIONS = [
    {'date': '2023-10-07', 'killed': 1139, 'sourceType': 'official'},
    {'date': '2025-12-16', 'killed': 1539, 'sourceType': 'official'},
]


def fetch_csv(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'OilBurnTracker/1.0'})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT_SECS) as resp:
        return resp.read().decode('utf-8')


def fetch_json(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'OilBurnTracker/1.0'})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT_SECS) as resp:
        return json.loads(resp.read())


def is_valid_iso_date(value):
    if not isinstance(value, str) or not ISO_DATE_RE.match(value):
        return False
    try:
        datetime.strptime(value, '%Y-%m-%d')
        return True
    except ValueError:
        return False


def derive_opaque_id(region_key, source_id):
    if source_id is None:
        return ''
    text = str(source_id).strip()
    if not text:
        return ''
    digest = hashlib.sha256(f'{region_key}:{text}'.encode('utf-8')).hexdigest()[:12]
    return f'{region_key}:{digest}'


def parse_age(raw):
    if raw is None:
        return -1
    text = str(raw).strip()
    if not text:
        return -1
    try:
        val = int(float(text))
        return val if 0 <= val <= 130 else -1
    except (ValueError, TypeError):
        return -1


def parse_sex(raw):
    if raw is None:
        return -1
    text = str(raw).strip().lower()
    if text in ('f', 'female'):
        return 1
    if text in ('m', 'male'):
        return 0
    return -1


def parse_gaza_csv(csv_text):
    """Parse Gaza MoH individual records without fabricating dates for undated rows."""
    records = []
    dated_counts = {}
    undated_count = 0

    reader = csv.DictReader(csv_text.strip().splitlines())
    for row in reader:
        opaque_id = derive_opaque_id('gaza', row.get('id'))
        age = parse_age(row.get('age'))
        sex = parse_sex(row.get('sex'))
        update = (row.get('update') or '').strip()
        list_date = UPDATE_TO_DATE.get(update, '')
        date_type = 'list_update' if list_date else ''
        records.append([opaque_id, age, sex, 0, list_date, date_type])

        if list_date:
            dated_counts[list_date] = dated_counts.get(list_date, 0) + 1
        else:
            undated_count += 1

    observations = []
    running = 0
    for list_date in sorted(dated_counts.keys()):
        running += dated_counts[list_date]
        observations.append({
            'date': list_date,
            'killed': running,
            'sourceType': 'moh_list',
        })

    return {
        'records': records,
        'dated_count': running,
        'undated_count': undated_count,
        'observations': observations,
        'as_of': max(dated_counts.keys()) if dated_counts else '',
    }


def _extract_west_bank_cumulative(day):
    """Extract cumulative count and provenance from a daily West Bank entry."""
    if not isinstance(day, dict):
        return None, None
    verified = day.get('verified')
    if isinstance(verified, dict):
        v_cum = verified.get('killed_cum')
        if isinstance(v_cum, (int, float)) and v_cum > 0:
            return int(v_cum), 'verified'
    raw_cum = day.get('killed_cum')
    if isinstance(raw_cum, (int, float)) and raw_cum > 0:
        return int(raw_cum), 'reported'
    return None, None


def parse_west_bank_observations(days):
    """
    Validate, sort, and deduplicate cumulative West Bank reports.
    Preserves missing gaps without resetting cumulative totals, and flags
    downward revisions explicitly instead of adding across revisions.
    """
    by_date = {}
    for day in days:
        if not isinstance(day, dict):
            continue
        date = day.get('report_date', '')
        if not is_valid_iso_date(date):
            continue
        killed, source_type = _extract_west_bank_cumulative(day)
        # Keep the entry if valid, or record None only when no prior valid entry for date exists
        if killed is not None:
            by_date[date] = (killed, source_type)
        elif date not in by_date:
            by_date[date] = (None, None)

    observations = []
    prev_killed = None
    last_valid_type = 'reported'

    for date in sorted(by_date.keys()):
        killed, source_type = by_date[date]
        if killed is None:
            # Missing report value — skip without zeroing prev_killed
            continue

        revised = prev_killed is not None and killed < prev_killed
        if prev_killed is None or killed != prev_killed:
            obs = {
                'date': date,
                'killed': killed,
                'sourceType': source_type,
            }
            if revised:
                obs['revised'] = True
            observations.append(obs)
            prev_killed = killed
        last_valid_type = source_type

    if not observations:
        return {
            'killed': 0,
            'as_of': '',
            'source_type': 'reported',
            'observations': [],
        }

    latest = observations[-1]
    return {
        'killed': latest['killed'],
        'as_of': latest['date'],
        'source_type': last_valid_type,
        'observations': observations,
    }


def build_gaza():
    print('Fetching Gaza killed-in-gaza CSV...')
    text = fetch_csv('https://data.techforpalestine.org/api/v3/killed-in-gaza.csv')
    parsed = parse_gaza_csv(text)
    print(
        f"  Gaza: {len(parsed['records'])} records "
        f"({parsed['dated_count']} dated through {parsed['as_of']}, {parsed['undated_count']} undated)"
    )
    return parsed


def build_west_bank():
    print('Fetching West Bank daily data...')
    data = fetch_json('https://data.techforpalestine.org/api/v2/west_bank_daily.min.json')
    parsed = parse_west_bank_observations(data)
    print(f"  West Bank: {parsed['killed']} cumulative (asOf {parsed['as_of']}, {len(parsed['observations'])} checkpoints)")
    return parsed


def build_lebanon_aggregate():
    latest = LEBANON_SOURCE_OBSERVATIONS[-1]
    return {
        'region': 'Lebanon',
        'regionIndex': 2,
        'killed': latest['killed'],
        'asOf': latest['date'],
        'source': SOURCES['lebanon'],
        'note': AGGREGATE_NOTE,
        'observations': list(LEBANON_SOURCE_OBSERVATIONS),
    }


def build_israel_aggregate():
    latest = ISRAEL_SOURCE_OBSERVATIONS[-1]
    return {
        'region': 'Israel',
        'regionIndex': 3,
        'killed': latest['killed'],
        'asOf': latest['date'],
        'source': SOURCES['israel'],
        'note': AGGREGATE_NOTE,
        'observations': list(ISRAEL_SOURCE_OBSERVATIONS),
    }


def compute_dataset_version(individual_records, aggregates, build_date):
    h = hashlib.sha256()
    h.update(json.dumps(individual_records, separators=(',', ':')).encode('utf-8'))
    h.update(json.dumps(aggregates, separators=(',', ':'), sort_keys=True).encode('utf-8'))
    return f'v2-{build_date}-{h.hexdigest()[:8]}'


def validate_record_counts(gaza_count, west_bank_count, total_count, existing_count=None):
    if gaza_count < MIN_GAZA_RECORDS:
        raise RuntimeError(
            f'Integrity check failed: Gaza count ({gaza_count}) below floor ({MIN_GAZA_RECORDS})'
        )
    if west_bank_count < MIN_WEST_BANK_RECORDS:
        raise RuntimeError(
            f'Integrity check failed: West Bank count ({west_bank_count}) below floor ({MIN_WEST_BANK_RECORDS})'
        )
    if total_count < MIN_TOTAL_RECORDS:
        raise RuntimeError(
            f'Integrity check failed: total count ({total_count}) below floor ({MIN_TOTAL_RECORDS})'
        )
    if existing_count and existing_count > 0:
        min_allowed = int(existing_count * (1.0 - MAX_DROP_RATIO))
        if total_count < min_allowed:
            raise RuntimeError(
                f'Integrity check failed: total count dropped from {existing_count} to {total_count} '
                f'(below {min_allowed} allowed floor)'
            )


def validate_output_batch(memorial_output, anchors_output, existing_count=None):
    if memorial_output.get('schemaVersion') != 2 or anchors_output.get('schemaVersion') != 2:
        raise RuntimeError('Schema version must be 2 across memorial and anchors outputs')
    version = memorial_output.get('datasetVersion')
    if not isinstance(version, str) or not version.strip() or version != anchors_output.get('datasetVersion'):
        raise RuntimeError('Dataset version mismatch between memorial-data and casualty-anchors')

    records = memorial_output.get('individualRecords', [])
    aggregates = memorial_output.get('aggregates', [])
    wb_agg = next((a for a in aggregates if a.get('region') == 'West Bank'), None)
    wb_count = wb_agg.get('killed', 0) if wb_agg else 0
    total_count = memorial_output.get('count', 0)

    validate_record_counts(len(records), wb_count, total_count, existing_count)

    seen_ids = set()
    for row in records:
        if not isinstance(row, list) or len(row) != 6:
            raise RuntimeError('Invalid individual record tuple length')
        rid, _age, _sex, _region, report_date, date_type = row
        if rid:
            if not OPAQUE_ID_RE.match(rid):
                raise RuntimeError(f'Invalid opaque record id: {rid}')
            if rid in seen_ids:
                raise RuntimeError(f'Duplicate opaque record id: {rid}')
            seen_ids.add(rid)
        if report_date and not is_valid_iso_date(report_date):
            raise RuntimeError(f'Invalid report date in individual record: {report_date}')
        if date_type not in ('', 'list_update'):
            raise RuntimeError(f'Invalid date_type in individual record: {date_type}')

    for region_key, region_anchor in anchors_output.get('regions', {}).items():
        if region_anchor.get('asOf') and not is_valid_iso_date(region_anchor['asOf']):
            raise RuntimeError(f'Invalid asOf date for {region_key}')
        for obs in region_anchor.get('observations', []):
            if not is_valid_iso_date(obs.get('date', '')):
                raise RuntimeError(f'Invalid observation date for {region_key}: {obs}')
            if not isinstance(obs.get('killed'), int) or obs['killed'] < 0:
                raise RuntimeError(f'Invalid observation killed count for {region_key}: {obs}')


def build_artifacts(gaza_parsed, wb_parsed, now=None, existing_count=None):
    if now is None:
        now = datetime.now(timezone.utc)
    build_date = now.strftime('%Y-%m-%d')
    generated_at = now.isoformat()

    individual_records = list(gaza_parsed['records'])
    # Deterministic sort: dated list updates first, then undated, then by ID/age
    individual_records.sort(key=lambda r: (r[4] if r[4] else 'zzzz', r[0] or '', r[1] if r[1] >= 0 else 999))

    wb_aggregate = {
        'region': 'West Bank',
        'regionIndex': 1,
        'killed': wb_parsed['killed'],
        'asOf': wb_parsed['as_of'],
        'source': SOURCES['west_bank'],
        'note': AGGREGATE_NOTE,
        'observations': wb_parsed['observations'],
    }
    lebanon_aggregate = build_lebanon_aggregate()
    israel_aggregate = build_israel_aggregate()
    aggregates = [wb_aggregate, lebanon_aggregate, israel_aggregate]

    total_count = len(individual_records) + sum(a['killed'] for a in aggregates)
    dataset_version = compute_dataset_version(individual_records, aggregates, build_date)

    memorial_output = {
        'schemaVersion': 2,
        'datasetVersion': dataset_version,
        'generatedAt': generated_at,
        'count': total_count,
        'regions': REGIONS,
        'sources': SOURCES,
        'individualSummary': {
            'region': 'Gaza',
            'totalRecords': len(individual_records),
            'datedRecords': gaza_parsed['dated_count'],
            'undatedRecords': gaza_parsed['undated_count'],
            'asOf': gaza_parsed['as_of'],
        },
        'individualRecords': individual_records,
        'aggregates': aggregates,
    }

    anchors_output = {
        'schemaVersion': 2,
        'datasetVersion': dataset_version,
        'generatedAt': generated_at,
        'regions': {
            'gaza': {
                'killed': gaza_parsed['dated_count'],
                'asOf': gaza_parsed['as_of'],
                'undatedCount': gaza_parsed['undated_count'],
                'totalRegistryRecords': len(individual_records),
                'observations': gaza_parsed['observations'],
            },
            'west_bank': {
                'killed': wb_parsed['killed'],
                'asOf': wb_parsed['as_of'],
                'sourceType': wb_parsed['source_type'],
                'observations': wb_parsed['observations'],
            },
            'lebanon': {
                'killed': lebanon_aggregate['killed'],
                'asOf': lebanon_aggregate['asOf'],
                'sourceType': 'official',
                'observations': lebanon_aggregate['observations'],
            },
            'israel': {
                'killed': israel_aggregate['killed'],
                'asOf': israel_aggregate['asOf'],
                'sourceType': 'official',
                'observations': israel_aggregate['observations'],
            },
        },
        'sources': SOURCES,
    }

    validate_output_batch(memorial_output, anchors_output, existing_count=existing_count)
    return memorial_output, anchors_output


def write_batch_atomic(memorial_output, anchors_output, out_path=OUT_PATH, anchors_path=ANCHORS_PATH):
    for p in (out_path, anchors_path):
        if os.path.isdir(p):
            raise IsADirectoryError(f'Target path is a directory: {p}')

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    os.makedirs(os.path.dirname(anchors_path), exist_ok=True)
    tmp_out = f'{out_path}.tmp.{os.getpid()}'
    tmp_anchors = f'{anchors_path}.tmp.{os.getpid()}'
    bak_out = f'{out_path}.bak.{os.getpid()}'
    replaced_out = False
    try:
        with open(tmp_out, 'w', encoding='utf-8') as f:
            json.dump(memorial_output, f, separators=(',', ':'))
        with open(tmp_anchors, 'w', encoding='utf-8') as f:
            json.dump(anchors_output, f, indent=2)
            f.write('\n')

        # Verify both staged JSON files parse cleanly before replacing targets
        with open(tmp_out, 'r', encoding='utf-8') as f:
            json.load(f)
        with open(tmp_anchors, 'r', encoding='utf-8') as f:
            json.load(f)

        if os.path.exists(out_path):
            shutil.copy2(out_path, bak_out)

        os.replace(tmp_out, out_path)
        replaced_out = True
        os.replace(tmp_anchors, anchors_path)

        if os.path.exists(bak_out):
            os.unlink(bak_out)
    except Exception:
        if replaced_out and os.path.exists(bak_out):
            try:
                os.replace(bak_out, out_path)
            except OSError:
                pass
        for p in (tmp_out, tmp_anchors, bak_out):
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                pass
        raise


def read_existing_count(out_path=OUT_PATH):
    if not os.path.exists(out_path):
        return None
    with open(out_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise RuntimeError(f'Corrupt memorial dataset at {out_path}')
    return data.get('count')


def main():
    existing_count = read_existing_count(OUT_PATH)
    gaza_parsed = build_gaza()
    wb_parsed = build_west_bank()
    memorial_output, anchors_output = build_artifacts(
        gaza_parsed,
        wb_parsed,
        existing_count=existing_count,
    )
    write_batch_atomic(memorial_output, anchors_output, OUT_PATH, ANCHORS_PATH)

    size_kb = os.path.getsize(OUT_PATH) / 1024
    print(f"\nTotal: {memorial_output['count']} entries (version {memorial_output['datasetVersion']})")
    print(f"  Gaza individual records: {len(memorial_output['individualRecords'])}")
    for agg in memorial_output['aggregates']:
        print(f"  {agg['region']} aggregate: {agg['killed']} (asOf {agg['asOf']})")
    print(f'Written to {OUT_PATH} ({size_kb:.0f} KB) and {ANCHORS_PATH}')


if __name__ == '__main__':
    main()
