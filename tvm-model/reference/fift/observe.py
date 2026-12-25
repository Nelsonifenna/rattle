"""Link a copy of the pinned VM with one extra log line at the start of each step."""

import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

VM = '1e582d881e2d1be3755c4668ce34c20df1b9a7fe29b3b1529615b4e5b03f704e'
START = 'int VmState::step() {\n  CHECK(code.not_null() && stack.not_null());'
OBSERVE = """
  {
    auto copy = code;
    const auto name = code->size() ? dispatch->dump_instr(copy.write()) : "implicit RET";
    const auto *fields = get_c0()->get_cdata();
    const auto saved = fields ? fields->save.get_d(4) : Ref<Cell>{};
    VM_LOG(this) << "STEP " << code->get_base_cell()->get_hash().to_hex()
        << " " << code->cur_pos() << " " << code->size()
        << " " << gas.gas_remaining << " " << get_c4()->get_hash().to_hex()
        << " " << (saved.not_null() ? saved->get_hash().to_hex() : "-");
    VM_LOG(this) << "DECODE " << copy->cur_pos() - code->cur_pos() << " " << name;
  }
"""


def build(sources: Path, binary: Path):
    root = sources / 'build'
    vm = sources / 'ton/crypto/vm/vm.cpp'
    code = vm.read_bytes()
    if hashlib.sha256(code).hexdigest() != VM or code.count(START.encode()) != 1:
        raise ValueError('Expected the pinned TON vm.cpp')
    if binary.exists():
        raise FileExistsError(binary)
    commands = json.loads((root / 'compile_commands.json').read_text())
    row, = (c for c in commands if Path(c['file']).resolve() == vm)
    compile_vm = shlex.split(row['command'])
    args = subprocess.check_output(['ninja', '-t', 'commands', 'crypto/fift'], cwd=root, text=True)
    link = shlex.split(args.splitlines()[-1])
    if link[:2] != [':', '&&'] or link[-2:] != ['&&', ':'] or link[link.index('-o') + 1] != 'crypto/fift':
        raise ValueError('Expected the Ninja link command for Fift')
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / 'observed.cpp'
        source.write_text(code.decode().replace(START, START + OBSERVE))
        obj = Path(work) / 'observed.o'
        compile_vm[compile_vm.index('-o') + 1] = str(obj)
        compile_vm[compile_vm.index(str(vm))] = str(source)
        compile_vm.append('-I' + str(vm.parent))
        subprocess.run(compile_vm, cwd=row['directory'], check=True)
        link = link[2:-2]
        link[link.index('-o') + 1] = str(binary)
        link.insert(link.index('crypto/libfift.a'), str(obj))
        subprocess.run(link, cwd=root, check=True)


if __name__ == '__main__':
    build(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
