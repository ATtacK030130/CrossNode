"""Statically inventory an extracted official SDK wheel; never import that SDK."""
import ast
import json
import pathlib
import sys

base = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.scratch/codex-native-archive-20261113/python-sdk/openai_codex')
output = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else '.scratch/codex-native-archive-20261113/python-inventory.json')
init = ast.parse((base / '__init__.py').read_text(encoding='utf-8'))
exports = next(ast.literal_eval(n.value) for n in init.body if isinstance(n, ast.Assign) and any(isinstance(x, ast.Name) and x.id == '__all__' for x in n.targets))
items = []
for filename in sorted(base.glob('*.py')):
    tree = ast.parse(filename.read_text(encoding='utf-8'))
    module = 'openai_codex.' + filename.stem
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and not node.name.startswith('_'):
            methods = []
            for member in node.body:
                if isinstance(member, (ast.FunctionDef, ast.AsyncFunctionDef)) and (not member.name.startswith('_') or member.name in ('__init__', '__enter__', '__exit__', '__aenter__', '__aexit__')):
                    returns = ast.unparse(member.returns) if member.returns else None
                    rpc = sorted(set(n.value for n in ast.walk(member) if isinstance(n, ast.Constant) and isinstance(n.value, str) and '/' in n.value and ' ' not in n.value and len(n.value) < 100))
                    methods.append(dict(name=member.name, async_method=isinstance(member, ast.AsyncFunctionDef), signature='(' + ast.unparse(member.args) + ')' + (' -> ' + returns if returns else ''), line=member.lineno, rpc_methods=rpc))
            fields = [dict(name=n.target.id, annotation=ast.unparse(n.annotation), line=n.lineno) for n in node.body if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and not n.target.id.startswith('_')]
            items.append(dict(module=module, name=node.name, kind='class', line=node.lineno, methods=methods, fields=fields))
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith('_'):
            items.append(dict(module=module, name=node.name, line=node.lineno, signature='(' + ast.unparse(node.args) + ')', kind='function'))
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                if isinstance(target, ast.Name) and target.id in exports:
                    items.append(dict(module=module, name=target.id, line=node.lineno, declaration=ast.unparse(node), kind='value_or_type_alias'))
missing = sorted(set(exports) - {item['name'] for item in items})
if missing:
    raise RuntimeError('Unresolved root exports: ' + ', '.join(missing))
result = dict(package='openai-codex', version='0.167.2', root_exports=exports, declarations=items, generated_protocol='Generated typed protocol models refer to the wire inventory; high-level public methods are listed independently. Source inspection is not SDK runtime acceptance.')
output.write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(dict(exports=len(exports), declarations=len(items), public_methods=sum(len(item.get('methods', [])) for item in items), unresolved_exports=missing)))
