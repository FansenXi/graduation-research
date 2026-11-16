"""Probe an unprivileged native helper and layered seccomp in an isolated CPU subprocess."""
import argparse
import base64
from datetime import datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
BATCH = Path(__file__).resolve().parents[1]

NATIVE = r"""
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#define DENY_NR(x) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, (x), 0, 1), BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM)

static int test_fork(void) {
    errno=0;
    long result=syscall(SYS_fork);
    int saved=errno;
    if (result==0) _exit(93);
    if (result>0) { int status; waitpid((pid_t)result,&status,0); }
    printf("fork_result=%ld fork_errno=%d\n",result,saved);
    return result==-1 && saved==EPERM;
}
int main(int argc, char **argv) {
    if (argc<2 || setsid()==-1) { perror("setsid"); return 10; }
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data,arch)),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data,nr)),
        BPF_JUMP(BPF_JMP|BPF_JSET|BPF_K, 0x40000000U, 0, 1),
        BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM),
        BPF_JUMP(BPF_JMP|BPF_JGE|BPF_K, 512, 0, 2),
        BPF_JUMP(BPF_JMP|BPF_JGT|BPF_K, 547, 1, 0),
        BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM),
        DENY_NR(SYS_fork), DENY_NR(SYS_vfork), DENY_NR(SYS_clone),
    #ifdef SYS_clone3
        DENY_NR(SYS_clone3),
    #endif
        DENY_NR(SYS_setsid), DENY_NR(SYS_setpgid),
        BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog prog={.len=(unsigned short)(sizeof(filter)/sizeof(filter[0])),.filter=filter};
    if (prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)!=0) { perror("no_new_privs"); return 11; }
    if (prctl(PR_SET_SECCOMP,SECCOMP_MODE_FILTER,&prog)!=0) { perror("seccomp"); return 12; }
    printf("NATIVE pid=%ld sid=%ld pgid=%ld mode=%d\n",(long)getpid(),(long)getsid(0),(long)getpgrp(),
           prctl(PR_GET_SECCOMP,0,0,0,0));
    if (!test_fork()) return 13;
    fflush(stdout);
    execv(argv[1],&argv[1]);
    perror("execv");
    return 14;
}
"""

CHILD = r"""
import ctypes,errno,json,os,platform,sys
class Filter(ctypes.Structure):
    _fields_=[('code',ctypes.c_ushort),('jt',ctypes.c_ubyte),('jf',ctypes.c_ubyte),('k',ctypes.c_uint)]
class Program(ctypes.Structure):
    _fields_=[('length',ctypes.c_ushort),('filter',ctypes.POINTER(Filter))]
libc=ctypes.CDLL(None,use_errno=True)
libc.prctl.restype=ctypes.c_int
libc.syscall.restype=ctypes.c_long
rules=(Filter*6)(Filter(0x20,0,0,0),Filter(0x15,0,1,59),Filter(0x06,0,0,0x00050000|errno.EPERM),
                Filter(0x15,0,1,322),Filter(0x06,0,0,0x00050000|errno.EPERM),Filter(0x06,0,0,0x7fff0000))
program=Program(len(rules),rules)
install=libc.prctl(22,2,ctypes.byref(program),0,0)
calls={}
for name,nr,args in [('execve',59,(b'/definitely-missing-codex-probe',0,0)),
                     ('execveat',322,(-100,b'/definitely-missing-codex-probe',0,0,0)),
                     ('fork',57,()),('clone3',435,(0,0))]:
    ctypes.set_errno(0)
    result=libc.syscall(nr,*args)
    saved=ctypes.get_errno()
    if result==0 and name=='fork':os._exit(94)
    if result>0 and name=='fork':os.waitpid(result,0)
    calls[name]={'result':result,'errno':saved}
info={'pid':os.getpid(),'sid':os.getsid(0),'pgid':os.getpgrp(),'install_result':install,
      'seccomp_mode':libc.prctl(21,0,0,0,0),'calls':calls,'cuda_visible_devices':os.getenv('CUDA_VISIBLE_DEVICES'),
      'torch_imported':'torch' in sys.modules,'machine':platform.machine()}
print('CHILD='+json.dumps(info,sort_keys=True),flush=True)
assert install==0 and all(v['result']==-1 and v['errno']==errno.EPERM for v in calls.values())
assert info['cuda_visible_devices']=='' and not info['torch_imported']
"""


def run(output):
    output=Path(output).resolve()
    if output.parent!=(BATCH/'results').resolve() or output.exists():
        raise ValueError('output must be a new B099 result')
    native=base64.b64encode(NATIVE.encode()).decode()
    child=base64.b64encode(CHILD.encode()).decode()
    payload=f"""import base64,json,os,pathlib,platform,shutil,subprocess,sys,tempfile
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
result={{'uid':os.getuid(),'kernel':platform.release(),'machine':platform.machine(),
         'python':sys.executable,'compiler':shutil.which('cc') or shutil.which('gcc'),
         'cuda_visible_devices':os.environ.get('CUDA_VISIBLE_DEVICES')}}
with tempfile.TemporaryDirectory(prefix='b099-seccomp-probe-') as directory:
    root=pathlib.Path(directory)
    status=pathlib.Path('/proc/self/status').read_text()
    result['parent_security']={{line.split(':',1)[0]:line.split(':',1)[1].strip()
                              for line in status.splitlines()
                              if line.startswith(('Seccomp:','NoNewPrivs:','Seccomp_filters:'))}}
    if result['compiler'] and result['machine'] in ('x86_64','amd64'):
        source=root/'probe.c';binary=root/'probe'
        source.write_bytes(base64.b64decode({native!r}))
        compiled=subprocess.run([result['compiler'],'-std=c11','-O2','-Wall','-Wextra',str(source),'-o',str(binary)],
                                stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=30)
        result['compile_returncode']=compiled.returncode;result['compile_output']=compiled.stdout
        if compiled.returncode==0:
            test=subprocess.run([str(binary),sys.executable,'-I','-S','-B','-c',
                                 base64.b64decode({child!r}).decode()],stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT,text=True,timeout=20)
            result['probe_returncode']=test.returncode;result['probe_output']=test.stdout
    result['torch_imported']='torch' in sys.modules
result['temporary_removed']=not pathlib.Path(directory).exists()
print('PROBE_RESULT='+json.dumps(result,sort_keys=True))
"""
    env=os.environ.copy()
    if not env.get('SSH_ASKPASS'):
        askpass=Path(env['USERPROFILE'])/'.ssh/desay-askpass.cmd'
        if not askpass.is_file():raise ValueError('local SSH askpass entry is unavailable')
        env['SSH_ASKPASS']=str(askpass)
    env['SSH_ASKPASS_REQUIRE']='force'
    command=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
             '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-o','PreferredAuthentications=password',
             '-o','PubkeyAuthentication=no','desay@10.128.131.169','docker','exec','-i',
             '-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','xfs-grad-trajectory169-gpu4-v2',
             '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_baseline_20261030/env/bin/python','-']
    result=subprocess.run(command,input=payload,text=True,encoding='utf-8',errors='replace',
                          stdout=subprocess.PIPE,stderr=subprocess.STDOUT,env=env,timeout=90)
    record={'schema':'b099_seccomp_cpu_probe.v1','created_at':datetime.now().astimezone().isoformat(),
            'source_sha256':sha256(Path(__file__).read_bytes()).hexdigest(),'native_sha256':sha256(NATIVE.encode()).hexdigest(),
            'child_sha256':sha256(CHILD.encode()).hexdigest(),'exit_code':result.returncode,'output':result.stdout,
            'scope':'synthetic CPU subprocess; no weights, CARLA, CUDA initialization or privileged installation'}
    with output.open('x',encoding='utf-8',newline='\n') as stream:
        json.dump(record,stream,ensure_ascii=False,indent=2);stream.write('\n')
    print(result.stdout)
    if result.returncode:raise SystemExit(result.returncode)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--out',required=True)
    run(parser.parse_args().out)
