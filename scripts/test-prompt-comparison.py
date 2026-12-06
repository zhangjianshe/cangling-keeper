"""Offline evaluator checks; no model, credentials, or Keeper instance required."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile

repo = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('comparison', repo / 'scripts/eval-prompt-comparison.py')
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)


def run(tool, output=None, status='succeeded'):
    return {'id': tool, 'tool': tool, 'arguments': {'path': 'x'},
            'status': status, 'output': json.dumps(output or {})}


read = run('read_file')
assert comparison.metrics([read, read])['repeatCandidateCount'] == 1
assert comparison.metrics([read, run('write_file', {'applied': True}), read])['repeatCandidateCount'] == 0
assert comparison.metrics([read, run('apply_patch', {'unchanged': True}), read])['repeatCandidateCount'] == 1
assert comparison.metrics([read, run('run_command', status='failed'), read])['repeatCandidateCount'] == 0
measured = comparison.metrics([run('update_plan', {'unchanged': True}), run('run_tests', {'reused': True})])
assert measured['unchangedPlanSubmissions'] == 1 and measured['reusedTestRequests'] == 1
assert measured['repeatCandidateCount'] == 0
test_output = {'testId': 'unittest:.:test*.py', 'testFingerprint': 'same-source',
               'testSummary': {'verdict': 'passed', 'total': 2}}
first = run('run_tests', test_output)
second = run('run_tests', test_output)
second['arguments']['rerunReason'] = 'Different metadata does not change the test target'
measured = comparison.metrics([first, second])
assert len(measured['successfulTestRepeatCandidates']) == 1
assert comparison.metrics([first, run('write_file', {'applied': True}), second])['successfulTestRepeatCandidates'] == []

for case in comparison.cases(repo):
    with tempfile.TemporaryDirectory() as folder:
        for name, text in case['files'].items():
            Path(folder, name).write_text(text)
        result = subprocess.run([sys.executable, '-c', case['checks'] + '\nunittest.main()'],
                                cwd=folder, capture_output=True, text=True, timeout=20)
        assert result.returncode != 0, 'Unmodified fixture passed: ' + case['id']

print('PASS: repetition/mutation boundaries, unchanged plans, reused tests, six failing baselines')
