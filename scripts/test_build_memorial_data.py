import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from datetime import datetime, timezone

MODULE_PATH = os.path.join(os.path.dirname(__file__), 'build-memorial-data.py')
_spec = importlib.util.spec_from_file_location('build_memorial_data', MODULE_PATH)
builder = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(builder)


class TestBuildMemorialData(unittest.TestCase):
    def test_rejects_matching_empty_versions(self):
        for version in (None, '', '  ', 1):
            batch = {'schemaVersion': 2, 'datasetVersion': version}
            with self.assertRaisesRegex(RuntimeError, 'version mismatch'):
                builder.validate_output_batch(batch, batch)

    def test_opaque_id_is_stable_across_earlier_insertions(self):
        csv_a = "id,age,sex,update\nabc-1,24,f,2\nabc-2,30,m,3\n"
        csv_b = "id,age,sex,update\nnew-0,5,f,1\nabc-1,24,f,2\nabc-2,30,m,3\n"
        parsed_a = builder.parse_gaza_csv(csv_a)
        parsed_b = builder.parse_gaza_csv(csv_b)

        self.assertEqual(parsed_a['records'][0][0], parsed_b['records'][1][0])
        self.assertEqual(parsed_a['records'][1][0], parsed_b['records'][2][0])
        self.assertTrue(parsed_a['records'][0][0].startswith('gaza:'))

    def test_missing_upstream_id_or_unknown_sex_preserved(self):
        csv_text = "id,age,sex,update\n,,unknown,2\n"
        parsed = builder.parse_gaza_csv(csv_text)
        rec = parsed['records'][0]
        self.assertEqual(rec[0], '')
        self.assertEqual(rec[1], -1)
        self.assertEqual(rec[2], -1)
        self.assertEqual(rec[4], '2024-01-05')
        self.assertEqual(rec[5], 'list_update')

    def test_gaza_undated_rows_tracked_without_fabricating_dates(self):
        csv_text = (
            "id,age,sex,update\n"
            "r1,10,m,1\n"
            "r2,20,f,2\n"
            "r3,30,m,\n"
            "r4,40,f,99\n"
        )
        parsed = builder.parse_gaza_csv(csv_text)
        self.assertEqual(parsed['dated_count'], 2)
        self.assertEqual(parsed['undated_count'], 2)
        self.assertEqual(parsed['as_of'], '2024-01-05')
        self.assertEqual(
            parsed['observations'],
            [
                {'date': '2023-10-24', 'killed': 1, 'sourceType': 'moh_list'},
                {'date': '2024-01-05', 'killed': 2, 'sourceType': 'moh_list'},
            ],
        )

    def test_west_bank_handles_missing_gaps_without_double_counting(self):
        days = [
            {'report_date': '2024-01-01', 'verified': {'killed_cum': 500}},
            {'report_date': '2024-01-02', 'verified': {'killed_cum': 505}},
            {'report_date': '2024-01-03'},  # missing
            {'report_date': '2024-01-04', 'verified': {'killed_cum': 508}},
        ]
        res = builder.parse_west_bank_observations(days)
        self.assertEqual(res['killed'], 508)
        self.assertEqual(res['as_of'], '2024-01-04')
        self.assertEqual([o['killed'] for o in res['observations']], [500, 505, 508])

    def test_west_bank_handles_revisions_explicitly_without_overcounting(self):
        days = [
            {'report_date': '2024-01-04', 'verified': {'killed_cum': 508}},
            {'report_date': '2024-01-02', 'verified': {'killed_cum': 505}},
            {'report_date': '2024-01-03', 'verified': {'killed_cum': 503}},
            {'report_date': '2024-01-01', 'verified': {'killed_cum': 500}},
            # Duplicate date with updated verified value
            {'report_date': '2024-01-02', 'verified': {'killed_cum': 505}},
        ]
        res = builder.parse_west_bank_observations(days)
        self.assertEqual(res['killed'], 508)
        self.assertEqual([o['killed'] for o in res['observations']], [500, 505, 503, 508])
        self.assertTrue(res['observations'][2].get('revised'))

    def test_build_artifacts_separates_aggregates_and_preserves_files_on_failure(self):
        # Build synthetic minimal Gaza & West Bank above floors by relaxing module floors temporarily
        old_gaza = builder.MIN_GAZA_RECORDS
        old_wb = builder.MIN_WEST_BANK_RECORDS
        old_total = builder.MIN_TOTAL_RECORDS
        try:
            builder.MIN_GAZA_RECORDS = 1
            builder.MIN_WEST_BANK_RECORDS = 1
            builder.MIN_TOTAL_RECORDS = 1

            gaza = builder.parse_gaza_csv("id,age,sex,update\ng1,12,f,1\ng2,-1,,\n")
            wb = builder.parse_west_bank_observations(
                [{'report_date': '2024-01-01', 'verified': {'killed_cum': 508}}]
            )
            now = datetime(2026, 12, 15, 0, 0, tzinfo=timezone.utc)
            memorial, anchors = builder.build_artifacts(gaza, wb, now=now)

            self.assertEqual(memorial['schemaVersion'], 2)
            self.assertEqual(memorial['datasetVersion'], anchors['datasetVersion'])
            # Only Gaza records are in individualRecords; West Bank, Lebanon, Israel are aggregates
            self.assertEqual(len(memorial['individualRecords']), 2)
            self.assertEqual([a['region'] for a in memorial['aggregates']], ['West Bank', 'Lebanon', 'Israel'])
            self.assertEqual(anchors['regions']['gaza']['killed'], 1)
            self.assertEqual(anchors['regions']['gaza']['undatedCount'], 1)
            self.assertEqual(anchors['regions']['west_bank']['killed'], 508)

            # Exercise the same Node validator that gates weekly publication.
            with tempfile.TemporaryDirectory() as tmp:
                public = os.path.join(tmp, 'public')
                os.mkdir(public)
                builder.write_batch_atomic(memorial, anchors, os.path.join(public, 'memorial-data.json'),
                                           os.path.join(public, 'casualty-anchors.json'))
                subprocess.run(['node', os.path.join(os.path.dirname(__file__), 'validate-datasets.js'),
                                '--memorial-only', '--root', tmp], check=True)

            # Atomic publish failure leaves prior files intact
            with tempfile.TemporaryDirectory() as tmp:
                out_file = os.path.join(tmp, 'memorial-data.json')
                anchors_dir = os.path.join(tmp, 'casualty-anchors.json')
                with open(out_file, 'w', encoding='utf-8') as f:
                    json.dump({'sentinel': True}, f)
                os.mkdir(anchors_dir)  # Force IsADirectoryError on open(tmp)/replace

                with self.assertRaises(OSError):
                    builder.write_batch_atomic(memorial, anchors, out_file, anchors_dir)

                with open(out_file, 'r', encoding='utf-8') as f:
                    self.assertEqual(json.load(f), {'sentinel': True})
        finally:
            builder.MIN_GAZA_RECORDS = old_gaza
            builder.MIN_WEST_BANK_RECORDS = old_wb
            builder.MIN_TOTAL_RECORDS = old_total


if __name__ == '__main__':
    unittest.main()
