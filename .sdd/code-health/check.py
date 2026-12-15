"""Opt-in, advisory only. Read Git blobs, never execute the code being measured."""
import ast
from collections import defaultdict
from fnmatch import fnmatchcase
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

EXTENSIONS = {'.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py'}
IGNORE = {'.sdd', 'node_modules', 'vendor', 'dist', 'build', 'out', 'coverage',
          '__generated__', 'generated', 'fixtures', '__fixtures__', 'demo-data'}
TESTS = {'test', 'tests', 'testing', '__tests__', 'e2e'}
RULES = {'function': 'max-lines-per-function', 'depth': 'max-depth',
         'params': 'max-params', 'complexity': 'complexity'}


def git(*args, data=None):
    return subprocess.run(['git', *args], input=data, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, check=True, timeout=20).stdout


def category(name, config):
    path = Path(name)
    if path.suffix not in EXTENSIONS or IGNORE.intersection(path.parts):
        return None
    if any(re.search(r'-(notes|uxkit|design)$', part, re.I) and part != 'release-notes'
           for part in path.parts[:-1]):
        return None
    if re.search(r'\.(generated|gen|min|d)\.[^.]+$', name):
        return None
    if any(fnmatchcase(name, pattern) for pattern in config['exclude']):
        return None
    if TESTS.intersection(path.parts) or re.search(r'(^test_|_test$|\.(test|spec)$)', path.stem):
        return 'test'
    return 'source'


def changes(mode, config):
    if mode == '--duplicates':
        for row in git('ls-tree', '-rz', 'HEAD').split(b'\0'):
            if row.startswith(b'100'):
                info, name = row.split(b'\t', 1)
                yield os.fsdecode(name), None, info.split()[2]
        return
    args = ['HEAD^1', 'HEAD'] if mode == '--commit' else ['--cached']
    records = iter(git('diff', '--raw', '--no-abbrev', '-z', '-M', '--diff-filter=AMRT',
                       *args, '--').split(b'\0'))
    for row in records:
        if not row:
            break
        before, after, old, new, status = row.split()
        name = next(records)
        if status.startswith(b'R'):
            if not category(os.fsdecode(name), config):
                old = None
            name = next(records)
        if after.startswith(b'100'):
            yield os.fsdecode(name), old if before.startswith(b':100') else None, new


def snapshots(mode, config):
    selected = []
    keys = set()
    for name, old, new in changes(mode, config):
        kind = category(name, config)
        if not kind or old == new:
            continue
        if mode == '--duplicates' and (kind == 'test' or name in config.get('duplicate_exclude', [])):
            continue
        selected.append((kind, name, old, new))
        keys.add(new)
        if old:
            keys.add(old)
    if not keys:
        return
    data = git('cat-file', '--batch', data=b'\n'.join(keys) + b'\n')
    blobs = {None: ''}
    start = 0
    for _ in keys:
        end = data.index(b'\n', start)
        key, _, size = data[start:end].split()
        start = end + 1
        blobs[key] = data[start:start+int(size)].decode('utf8', 'replace')
        start += int(size) + 1
    for kind, name, old, new in selected:
        text = blobs[new]
        if '\0' in text or re.search(r'(?im)^\s*(?:#|//|/\*|\*)\s*(?:@generated\b|code generated\b|auto-generated\b)', text[:1024]):
            continue
        yield kind, name, blobs[old], text


class Structure(ast.NodeVisitor):
    """Count each function separately. A nested function starts at depth zero."""
    def __init__(self):
        self.depth = self.peak = 0
        self.complexity = 1

    def visit_FunctionDef(self, node):
        pass

    visit_AsyncFunctionDef = visit_Lambda = visit_ClassDef = visit_FunctionDef

    def visit_If(self, node):
        # Python represents an elif chain as successive nested orelse nodes.
        self.depth += 1
        self.peak = max(self.peak, self.depth)
        while True:
            self.complexity += 1
            self.visit(node.test)
            for child in node.body:
                self.visit(child)
            if len(node.orelse) != 1 or not isinstance(node.orelse[0], ast.If) or node.orelse[0].col_offset != node.col_offset:
                for child in node.orelse:
                    self.visit(child)
                break
            node = node.orelse[0]
        self.depth -= 1

    def generic_visit(self, node):
        nested = isinstance(node, (ast.For, ast.AsyncFor, ast.While, ast.Try,
                                   ast.With, ast.AsyncWith)) or type(node).__name__ in ('Match', 'TryStar')
        if nested:
            self.depth += 1
            self.peak = max(self.peak, self.depth)
        if isinstance(node, (ast.For, ast.AsyncFor, ast.While, ast.IfExp, ast.ExceptHandler)):
            self.complexity += 1
        elif isinstance(node, ast.BoolOp):
            self.complexity += len(node.values) - 1
        elif isinstance(node, ast.comprehension):
            self.complexity += 1 + len(node.ifs)
        elif type(node).__name__ == 'match_case':
            self.complexity += 1
        super().generic_visit(node)
        if nested:
            self.depth -= 1


def python_metrics(text):
    for node in ast.walk(ast.parse(text)):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        visitor = Structure()
        for child in ast.iter_child_nodes(node):
            visitor.visit(child)
        args = node.args
        params = len(args.posonlyargs + args.args + args.kwonlyargs) + bool(args.vararg) + bool(args.kwarg)
        values = dict(function=node.end_lineno-node.lineno+1, params=params,
                      depth=visitor.peak, complexity=visitor.complexity)
        for rule, value in values.items():
            yield rule, getattr(node, 'name', ''), value, node.lineno


def js_metrics(files, limits, metrics):
    binary = Path('node_modules/.bin/oxlint').absolute()
    rules = {key: ['warn', limits[rule]] for rule, key in RULES.items()}
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / 'rules.json').write_text(json.dumps({'categories': {'correctness': 'off'}, 'rules': rules}))
        for filename, text in files.items():
            (root / filename).write_text(text, encoding='utf8')
        result = subprocess.run([str(binary), '--threads=1', '--disable-nested-config',
                                 '-c', 'rules.json', '-f', 'json', '.'], cwd=root,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=True)
        for diag in json.loads(result.stdout)['diagnostics']:
            rule = next((r for r, key in RULES.items() if diag.get('code') == 'eslint('+key+')'), None)
            if rule is None:
                continue
            message = diag['message']
            match = re.search(r'(?:\((\d+)\)|complexity of (\d+))\. Maximum', message)
            if not match:
                raise ValueError('unknown oxlint output')
            label = re.search(r"function ['\x60](.*?)['\x60]", message, re.I)
            metric = (rule, label.group(1) if label else '', int(match[1] or match[2]),
                      diag['labels'][0]['span']['line'])
            metrics[Path(diag['filename']).name].append(metric)


def regressions(old, new, limits):
    # Pair repeated anonymous functions conservatively by rule and size, not line number.
    previous = defaultdict(list)
    for rule, label, value, _ in sorted(old, key=lambda item: item[2]):
        previous[rule, label].append(value)
    for rule, label, value, line in sorted(new, key=lambda item: -item[2]):
        if value <= limits[rule]:
            continue
        available = previous[rule, label]
        if available and available[-1] >= value:
            available.pop()
        else:
            yield line, '%s %d > %d' % (rule, value, limits[rule])


def scan(rows, config, notices):
    groups = defaultdict(dict)
    metrics = defaultdict(list)
    pairs = []
    for i, (kind, name, old, new) in enumerate(rows):
        limits = config[kind]
        before, after = len(old.splitlines()), len(new.splitlines())
        if after > max(before, limits['lines']):
            note = '重点评审，说明是否拆分' if after > limits['review'] else '建议检查职责'
            notices.append((name, 1, '%d → %d 行，%s' % (before, after, note)))
        suffix = Path(name).suffix
        keys = [str(i)+'a'+suffix, str(i)+'b'+suffix]
        pairs.append((kind, name, keys))
        for key, text in zip(keys, (old, new)):
            if not text:
                continue
            if suffix == '.py':
                try:
                    metrics[key].extend(python_metrics(text))
                except (SyntaxError, ValueError, RecursionError):
                    notices.append((name, 1, 'Python 结构分析未完成'))
            else:
                groups[kind][key] = text
    for kind, files in groups.items():
        try:
            js_metrics(files, config[kind], metrics)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError):
            notices.append(('', 1, 'oxlint 结构分析未完成，请检查依赖和版本'))
    for kind, name, (a, b) in pairs:
        for line, message in regressions(metrics[a], metrics[b], config[kind]):
            notices.append((name, line, message))


def duplicates(rows, width, notices):
    seen = {}
    reported = set()
    for _, name, _, text in rows:
        lines = [(n, s.strip()) for n, s in enumerate(text.splitlines(), 1)
                 if s.strip() and not s.lstrip().startswith(('#', '//'))]
        for i in range(len(lines)-width+1):
            block = tuple(line for _, line in lines[i:i+width])
            if len(set(block)) < 5 or sum(map(len, block)) < 200:
                continue
            first, line = seen.setdefault(block, (name, lines[i][0]))
            if first != name and (first, name) not in reported:
                reported.add((first, name))
                notices.append((name, lines[i][0], '重复片段 ≥ %d 行，另见 %s:%d' % (width, first, line)))


def display(notices, count):
    summary = '代码规范试用 · 检查 %d 个文件 · %d 条提醒（不拦截）' % (count, len(notices))
    print(summary)
    for name, line, info in notices[:30]:
        # Keep untrusted paths on a single line and out of workflow commands.
        message = json.dumps('%s:%d %s' % (name, line, info), ensure_ascii=False)
        if os.environ.get('GITHUB_ACTIONS') == 'true':
            print('::warning::' + message.replace('%', '%25'))
        else:
            print('  ' + message)
    if len(notices) > 30:
        print('只显示前 30 条')
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf8') as report:
            report.write(summary + '\n')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--staged'
    if len(sys.argv) == 1 and os.environ.get('GITHUB_ACTIONS') == 'true':
        if os.environ.get('GITHUB_EVENT_NAME') not in ('pull_request', 'push'):
            return
        mode = '--commit'
    if mode not in ('--staged', '--commit', '--duplicates'):
        raise ValueError('unknown mode')
    path = Path(__file__).with_name('limits.json')
    if path.is_symlink() or not path.is_file():
        raise ValueError('invalid limits file')
    config = json.loads(path.read_text(encoding='utf8'))
    if not 5 <= config['duplicate_lines'] <= 100:
        raise ValueError('invalid duplicate_lines')
    rows = list(snapshots(mode, config))
    notices = []
    if mode == '--duplicates':
        duplicates(rows, config['duplicate_lines'], notices)
    else:
        scan(rows, config, notices)
    display(notices, len(rows))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Never print a traceback or source from a private working tree.
        print('代码规范检查未完成（%s），试用期不拦截' % type(error).__name__)
