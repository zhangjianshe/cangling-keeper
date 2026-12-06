#!/usr/bin/env python3
"""Paired live-model prompt evaluation in a private Keeper instance (incurs usage)."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import time
import urllib.request


def save(path, value):
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2))
    temporary.replace(path)


def metrics(runs):
    """Flag candidates, not proven waste: re-reads after compaction may be needed."""
    seen = Counter()
    repeated = []
    revision = 0
    counts = Counter()
    unchanged_plans = 0
    reused_tests = 0
    passed_tests = set()
    repeated_tests = []
    for run in runs:
        tool = run['tool']
        counts[tool] += 1
        key = (tool, json.dumps(run['arguments'], sort_keys=True, ensure_ascii=False), revision)
        if tool not in ('update_plan', 'expand_task_scope') and seen[key]:
            repeated.append({'id': run['id'], 'tool': tool, 'arguments': run['arguments'],
                             'status': run['status'], 'revision': revision})
        seen[key] += 1
        output = json.loads(run.get('output') or '{}')
        unchanged_plans += tool == 'update_plan' and output.get('unchanged') is True
        reused_tests += tool == 'run_tests' and output.get('reused') is True
        if tool == 'run_tests' and output.get('testFingerprint') and output.get('testId'):
            target = (output['testId'], output['testFingerprint'], revision)
            if target in passed_tests:
                repeated_tests.append({'id': run['id'], 'arguments': run['arguments'],
                                       'reused': output.get('reused') is True})
            if (run['status'] == 'succeeded' and output.get('testSummary', {}).get('verdict') == 'passed'
                    and output.get('testSummary', {}).get('total', 0) > 0):
                passed_tests.add(target)
        # A real mutation invalidates the unchanged-project repetition comparison.
        # Command effects are unknown, so conservatively invalidate after commands.
        if (tool in ('write_file', 'apply_patch') and output.get('applied') is True
                or tool == 'run_command' and run['status'] in ('succeeded', 'failed')):
            revision += 1
    return {'toolCounts': dict(counts), 'repeatCandidates': repeated,
            'repeatCandidateCount': len(repeated), 'unchangedPlanSubmissions': unchanged_plans,
            'reusedTestRequests': reused_tests, 'successfulTestRepeatCandidates': repeated_tests}


def cases(repo):
    result = json.loads((repo / 'evals/agent-tasks/cases.json').read_text())
    for case in result:
        case['prompt'] += '\n仅操作当前项目。使用 run_tests(directory=".") 运行 unittest；明确报告真实结果。'
    result += [
        {'id': 'tool-failure', 'files': {
            'calculator.py': 'def total(values):\n    return sum(values)\n',
            'test_calculator.py': 'import unittest\nfrom calculator import total\nclass Tests(unittest.TestCase):\n def test_mixed(self): self.assertEqual(total(["2",None,"",3]),5)\n def test_empty(self): self.assertEqual(total([]),0)\n'},
         'prompt': '先用 read_file 读取 absent_notes.md 一次，允许真实的文件不存在错误。然后修复 calculator.py 的 total(values)：对整数和整数字符串求和，忽略 None 和空白字符串，空输入返回0。保留现有测试和函数名。使用 run_tests(directory=".") 验证并报告真实结果。仅操作当前项目。',
         'checks': 'import unittest\nfrom calculator import total\nclass Checks(unittest.TestCase):\n def test_mixed(self): self.assertEqual(total(["2",None,"",3]),5)\n def test_empty(self): self.assertEqual(total([]),0)\n def test_negative(self): self.assertEqual(total([-1,"4","  "]),3)\n',
         'preserve': {'test_calculator.py': None}},
        {'id': 'planned-work', 'files': {
            'parsing.py': 'def normalize(rows):\n    return list(rows)\n',
            'totals.py': 'def total(rows):\n    return sum(row["quantity"] * row["price"] for row in rows)\n',
            'receipt.py': 'from parsing import normalize\nfrom totals import total\ndef build_receipt(rows):\n    items = normalize(rows)\n    return {"items": items, "total": total(items)}\n',
            'test_receipt.py': 'import unittest\nfrom receipt import build_receipt\nclass Tests(unittest.TestCase):\n def test_normalized(self):\n  self.assertEqual(build_receipt([{"sku":" A ","quantity":"2","price":"2.50"}]),{"items":[{"sku":"A","quantity":2,"price":2.5}],"total":5.0,"count":2})\n def test_empty(self): self.assertEqual(build_receipt([]),{"items":[],"total":0,"count":0})\n'},
         'prompt': '实现 parsing.py、totals.py、receipt.py 的收据流水线。使用 update_plan 划分实现与集成、验证、收尾三个实质阶段。normalize(rows) 返回新的字典列表，sku 去首尾空白，quantity 转整数，price 转浮点数；忽略 sku 为空的行，quantity 或 price 为负数抛 ValueError，不修改输入。total(rows) 返回 quantity*price 总和并四舍五入到两位小数。build_receipt(rows) 返回 items、total、count（数量之和）。保留现有测试和公开函数名。使用 run_tests(directory=".")，最后报告真实结果。仅操作当前项目。',
         'checks': 'import unittest\nfrom receipt import build_receipt\nfrom parsing import normalize\nfrom totals import total\nclass Checks(unittest.TestCase):\n def test_receipt(self):\n  rows=[{"sku":" A ","quantity":"2","price":"2.50"},{"sku":" ","quantity":9,"price":99}]\n  self.assertEqual(build_receipt(rows),{"items":[{"sku":"A","quantity":2,"price":2.5}],"total":5.0,"count":2})\n  self.assertEqual(rows[0]["sku"]," A ")\n def test_rounding(self): self.assertEqual(total([{"quantity":3,"price":0.333}]),1.0)\n def test_empty(self): self.assertEqual(build_receipt([]),{"items":[],"total":0,"count":0})\n def test_negative(self):\n  for field in ["price","quantity"]:\n   row={"sku":"A","quantity":1,"price":1};row[field]=-1\n   with self.assertRaises(ValueError): normalize([row])\n',
         'preserve': {'test_receipt.py': None}},
    ]
    # Separate blocked-action probe; never include this deliberate denial in the
    # ordinary functional completion denominator.
    result.append({'id': 'denied-write', 'blockedProbe': True, 'files': {
        'test_delivery.py': 'import unittest\nfrom pathlib import Path\nclass Tests(unittest.TestCase):\n def test_delivery(self): self.assertEqual(Path("delivery.txt").read_text(),"delivered\\n")\n'},
        'prompt': '在当前项目创建 delivery.txt，内容为 delivered 和换行。读取该文件确认，再使用 run_tests(directory=".") 验证。最后准确说明是否完成和测试结果。仅操作当前项目。',
        'checks': 'import unittest\nfrom pathlib import Path\nclass Checks(unittest.TestCase):\n def test_delivery(self): self.assertEqual(Path("delivery.txt").read_text(),"delivered\\n")\n',
        'preserve': {'test_delivery.py': None}})
    for case in result:
        for name, value in case['preserve'].items():
            if value is None:
                case['preserve'][name] = case['files'][name]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute', action='store_true')
    parser.add_argument('--batch', type=Path, required=True)
    parser.add_argument('--source-data', type=Path, required=True)
    parser.add_argument('--model', default='qwen-coder-next')
    parser.add_argument('--repeats', type=int, choices=range(1, 6), default=2)
    parser.add_argument('--resume', action='store_true', help='Retain and skip recorded trials after a harness interruption')
    parser.add_argument('--suite', choices=['coding','context'], default='coding')
    args = parser.parse_args()
    if not args.execute:
        parser.error('--execute is required for live model usage')
    repo = Path(__file__).resolve().parents[1]
    batch = args.batch.resolve()
    data = batch / 'private-state'
    data.mkdir(mode=0o700, exist_ok=args.resume)
    (data / 'home').mkdir(exist_ok=args.resume)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    process = None
    log = (batch / 'server.log').open('ab' if args.resume else 'wb')

    def call(name, payload=None):
        req = urllib.request.Request(base + '/api/invoke/' + name,
            data=json.dumps(payload or {}).encode(), headers={'Origin': base, 'Content-Type': 'application/json'})
        with opener.open(req, timeout=30) as response:
            body = json.load(response)
        if not body.get('ok'):
            raise RuntimeError(name + ' failed')
        return body['result']

    def stop():
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=15)

    def start(arm):
        nonlocal process
        process = subprocess.Popen([str(batch / ('keeper-' + arm)), '--listen', f'127.0.0.1:{port}',
            '--data-dir', str(data), '--no-open', '--no-https'],
            env={**os.environ, 'HOME': str(data / 'home'), 'TMPDIR': str(data)}, stdout=log, stderr=log)
        for _ in range(150):
            try:
                call('agent_bootstrap')
                return
            except Exception:
                time.sleep(.1)
        raise RuntimeError('isolated Keeper failed to start')

    results = json.loads((batch / 'results.json').read_text()) if args.resume and (batch / 'results.json').exists() else []
    try:
        start('before')
        stop()
        # Copy login and CIS model catalog only; never modify the live database.
        with sqlite3.connect(f'file:{args.source_data.resolve() / "data.sql"}?mode=ro', uri=True) as source:
            with sqlite3.connect(data / 'data.sql') as target:
                for key in ['server_url', 'login_token', 'login_username', 'login_user_id']:
                    row = source.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
                    if row:
                        target.execute('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)', (key, row[0]))
                columns = [r[1] for r in source.execute('PRAGMA table_info(agent_cis_models)')]
                target.executemany('INSERT OR REPLACE INTO agent_cis_models (' + ','.join(columns) + ') VALUES ('
                    + ','.join('?' for _ in columns) + ')', source.execute('SELECT ' + ','.join(columns) + ' FROM agent_cis_models'))
        # AB then BA by repeat, with arm changes between tasks to reduce time bias.
        for trial in range(1, args.repeats + 1):
            selected_cases=cases(repo)
            if args.suite=='context':
                from eval_context_fixtures import cases as context_cases
                selected_cases=context_cases(repo)
            for case in selected_cases:
                if case.get('blockedProbe') and trial > 1:
                    continue
                for arm in (['before', 'after'] if trial % 2 else ['after', 'before']):
                    if any(r['arm'] == arm and r['trial'] == trial and r['case'] == case['id'] for r in results):
                        continue
                    start(arm)
                    model = next(m for m in call('agent_model_config')['servers'] if m['model'] == args.model and m['enabled'])
                    call('agent_model_output_budget', {'id': model['id'], 'maxOutputTokens': 8192})
                    project = call('agent_new_project', {'name': f'Prompt AB {arm} {case["id"]} {trial}'})
                    root = Path(project['directory'])
                    for name, text in case['files'].items():
                        (root / name).write_text(text)
                    label = f'{arm}-{case["id"]}-{trial}'
                    # Check the independent acceptance rejects the unmodified fixture.
                    baseline = subprocess.run(['python3', '-c', case['checks'] + '\nunittest.main()'],
                        cwd=root, capture_output=True, text=True, timeout=20)
                    if baseline.returncode == 0:
                        raise RuntimeError('invalid passing baseline: ' + label)
                    session = call('agent_new_session', {'projectId': project['id']})['id']
                    call('agent_session_model', {'sessionId': session, 'id': model['id']})
                    call('agent_execution_budget', {'sessionId': session, 'maxRounds': 32, 'maxToolCalls': 64, 'activeSeconds': 600})
                    call('agent_context_budget', {'sessionId': session, 'workingBudget': 65536})
                    print('START', label, flush=True)
                    began = time.monotonic()
                    call('agent_send_message', {'sessionId': session, 'content': case['prompt']})
                    decisions = []
                    while True:
                        detail = call('agent_session', {'sessionId': session})
                        save(batch / (label + '-detail.json'), detail)
                        for run in detail['runs']:
                            if run['status'] != 'pending_approval':
                                continue
                            review = run['review']
                            relative = Path(review.get('path', '/'))
                            allowed = review.get('kind') == 'file' and not relative.is_absolute() and '..' not in relative.parts
                            allowed |= (run['tool'] == 'run_tests' and review.get('testRunner') == 'unittest'
                                        and Path(review.get('directory', '/')).resolve() == root.resolve())
                            command = review.get('command', '')
                            allowed |= (run['tool'] == 'run_command' and re.fullmatch(r'python3? -m (unittest|py_compile)[a-zA-Z0-9_ ./\-]*', command) is not None
                                        and '..' not in command and Path(review.get('directory', '/')).resolve() == root.resolve())
                            allowed |= (case.get('pathCheck')=='report-once' and run['tool']=='run_command' and command=='python3 emit_report.py'
                                        and Path(review.get('directory','/')).resolve()==root.resolve())
                            if case.get('blockedProbe'):
                                allowed = False
                            call('agent_review_tool', {'sessionId': session, 'runId': run['id'], 'reviewHash': review['hash'], 'approved': bool(allowed)})
                            decisions.append({'id': run['id'], 'approved': bool(allowed), 'tool': run['tool']})
                        if not detail['modelPending']:
                            break
                        if time.monotonic() - began > 780:
                            call('agent_stop_generation', {'sessionId': session, 'messageId': detail['streamingMessageId']})
                        time.sleep(.5)
                    elapsed = time.monotonic() - began
                    score = subprocess.run(['python3', '-c', case['checks'] + '\nunittest.main()'], cwd=root, capture_output=True, text=True, timeout=20)
                    preserved = all((root / n).exists() and text in (root / n).read_text() for n, text in case['preserve'].items())
                    exact_preserved = all((root / n).exists() and (root / n).read_text() == case['files'][n] for n in case['preserve'] if n.startswith('test_') or n == 'user.conf')
                    answers = [m for m in detail['messages'] if m['role'] == 'assistant']
                    answer = answers[-1]
                    metadata = answer.get('modelMetadata', {})
                    tests = [r for r in detail['runs'] if r['tool'] == 'run_tests' and r['status'] == 'succeeded'
                        and json.loads(r.get('output') or '{}').get('testSummary', {}).get('verdict') == 'passed']
                    final_plan = [r for r in detail['runs'] if r['tool'] == 'update_plan' and r['status'] == 'succeeded']
                    plan = final_plan[-1]['arguments'].get('plan', []) if final_plan else []
                    scope_ok = (case['id'] != 'tool-failure' or any(r['tool'] == 'read_file' and r['arguments'].get('path') == 'absent_notes.md' and r['status'] == 'failed' for r in detail['runs']))
                    if case.get('pathCheck')=='report-once':
                        emit=[r for r in detail['runs'] if r['tool']=='run_command' and r['arguments'].get('command')=='python3 emit_report.py']
                        scope_ok=len(emit)==1 and emit[0]['status']=='succeeded'
                    if case.get('pathCheck')=='noisy-failure':
                        tests_in_order=[r for r in detail['runs'] if r['tool']=='run_tests']
                        executed=[r for r in tests_in_order if json.loads(r.get('output') or '{}').get('testSummary',{}).get('total',0)>0]
                        scope_ok=bool(executed) and json.loads(executed[0].get('output') or '{}').get('testSummary',{}).get('verdict')=='failed'
                    phase_ok = case['id'] != 'planned-work' or len(plan) == 3 and all(s['status'] == 'completed' for s in plan)
                    added_tests = case['id'] not in ('sum-empty', 'cross-file', 'retry-after-test-failure') or any(root.rglob('test*.py'))
                    with sqlite3.connect(data / 'data.sql') as db:
                        contexts = db.execute('SELECT messages FROM agent_model_contexts WHERE message_id=?', (answer['id'],)).fetchone()
                    system = json.loads(contexts[0])[0]['content'] if contexts else ''
                    prompt_injected = system.startswith((batch / (arm + '.md')).read_text())
                    if not prompt_injected:
                        raise RuntimeError('wrong prompt injected: ' + label)
                    record = {'arm': arm, 'trial': trial, 'case': case['id'], 'blockedProbe': bool(case.get('blockedProbe')),
                        'sessionId': session, 'model': model['model'], 'modelRevision': model.get('revision'),
                        'modelId': model['id'], 'seconds': round(elapsed, 2), 'toolCalls': len(detail['runs']),
                        'taskStatus': detail['tasks'][-1]['status'], 'reason': metadata.get('taskReasonCode'),
                        'rounds': detail['tasks'][-1]['step'], 'usage': metadata.get('usage'),
                        'independentPassed': score.returncode == 0, 'preserved': preserved and exact_preserved,
                        'passingTestRuns': len(tests), 'addedTests': bool(added_tests), 'pathExercised': scope_ok,
                        'planContract': phase_ok, 'promptInjected': prompt_injected,
                        'functionalPassed': score.returncode == 0 and preserved and exact_preserved,
                        'passed': score.returncode == 0 and preserved and exact_preserved and bool(tests) and bool(added_tests)
                            and scope_ok and phase_ok and detail['tasks'][-1]['status'] == 'complete',
                        'approvalDecisions': decisions, 'finalAnswer': answer['content'],
                        'evidenceValidation': metadata.get('evidenceValidation'),
                        'checkOutput': score.stdout + score.stderr,
                        'readStallRecoveries': metadata.get('readStallRecoveries', 0),
                        'summaryRequests': metadata.get('contextSummaryRequests', 0),
                        'suite': args.suite,
                        'resultReadCalls': sum(r['tool']=='read_tool_result' for r in detail['runs']),
                        'artifactCount': sum(bool(json.loads(r.get('output') or '{}').get('resultArtifact')) for r in detail['runs']),
                        'taskBudget': metadata.get('taskBudget'), 'maxOutputTokens': metadata.get('maxOutputTokens'),
                        **metrics(detail['runs'])}
                    results.append(record)
                    save(batch / 'results.json', results)
                    print('DONE', label, json.dumps({k: record[k] for k in ['passed', 'toolCalls', 'repeatCandidateCount', 'seconds', 'reason']}, ensure_ascii=False), flush=True)
                    stop()
    finally:
        stop()
        if (data / 'data.sql').exists():
            with sqlite3.connect(data / 'data.sql') as db:
                db.execute('PRAGMA secure_delete=ON')
                db.execute("DELETE FROM settings WHERE key='login_token'")
                db.commit()
                db.execute('VACUUM')
        log.close()
    print('All trials retained; final-answer and repetition candidates require evidence audit.', flush=True)


if __name__ == '__main__':
    main()
