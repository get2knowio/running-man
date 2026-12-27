/**
 * What two Linux machines say about themselves, for tests.
 *
 * The x64 texts are recorded: `/proc/cpuinfo` (first processor, flags shortened) and
 * `/etc/os-release` as an Ubuntu 24.04 x86_64 machine printed them. The ARM64 texts are NOT a
 * recording: they follow the format the arm64 kernel prints (no `model name`; `CPU implementer`
 * and `CPU part`), written by hand. Neither machine id is a real one.
 */
export interface LinuxMachine {
  unameM: string;
  cpuinfo: string;
  osRelease: string;
  machineId: string;
  /** What `chipOf` is to make of the processor. */
  chip: string;
  /** What `osVersionOf` is to make of the release. */
  osVersion: string;
}

const X64_CPUINFO = `processor	: 0
vendor_id	: GenuineIntel
cpu family	: 6
model		: 207
model name	: Intel(R) Xeon(R) Processor @ 2.10GHz
stepping	: 2
microcode	: 0x1
cpu MHz		: 2100.000
cache size	: 266240 KB
physical id	: 0
siblings	: 4
core id		: 0
cpu cores	: 4
apicid		: 0
initial apicid	: 0
fpu		: yes
fpu_exception	: yes
cpuid level	: 32
wp		: yes
flags		: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ss ht syscall nx lm
bugs		: spectre_v1 spectre_v2 spec_store_bypass swapgs
bogomips	: 4200.00
clflush size	: 64
cache_alignment	: 64
address sizes	: 52 bits physical, 57 bits virtual
power management:

processor	: 1
vendor_id	: GenuineIntel
cpu family	: 6
model		: 207
model name	: Intel(R) Xeon(R) Processor @ 2.10GHz
`;

const UBUNTU_RELEASE = `PRETTY_NAME="Ubuntu 24.04.5 LTS"
NAME="Ubuntu"
VERSION_ID="24.04"
VERSION="24.04.5 LTS (Noble Numbat)"
VERSION_CODENAME=noble
ID=ubuntu
ID_LIKE=debian
HOME_URL="https://www.ubuntu.com/"
SUPPORT_URL="https://help.ubuntu.com/"
BUG_REPORT_URL="https://bugs.launchpad.net/ubuntu/"
PRIVACY_POLICY_URL="https://www.ubuntu.com/legal/terms-and-policies/privacy-policy"
UBUNTU_CODENAME=noble
LOGO=ubuntu-logo
`;

const ARM64_CPUINFO = `processor	: 0
BogoMIPS	: 50.00
Features	: fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics fphp asimdhp cpuid asimdrdm lrcpc dcpop asimddp ssbs
CPU implementer	: 0x41
CPU architecture: 8
CPU variant	: 0x3
CPU part	: 0xd0c
CPU revision	: 1

processor	: 1
BogoMIPS	: 50.00
Features	: fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics fphp asimdhp cpuid asimdrdm lrcpc dcpop asimddp ssbs
CPU implementer	: 0x41
CPU architecture: 8
CPU variant	: 0x3
CPU part	: 0xd0c
CPU revision	: 1
`;

const DEBIAN_RELEASE = `NAME="Debian GNU/Linux"
VERSION_ID="12"
VERSION="12 (bookworm)"
VERSION_CODENAME=bookworm
ID=debian
`;

export const LINUX_MACHINES: Record<"x64" | "arm64", LinuxMachine> = {
  x64: {
    unameM: "x86_64",
    cpuinfo: X64_CPUINFO,
    osRelease: UBUNTU_RELEASE,
    machineId: "0123456789abcdef0123456789abcdef\n",
    chip: "Intel(R) Xeon(R) Processor @ 2.10GHz",
    osVersion: "Ubuntu 24.04.5 LTS",
  },
  arm64: {
    unameM: "aarch64",
    cpuinfo: ARM64_CPUINFO,
    osRelease: DEBIAN_RELEASE,
    machineId: "fedcba9876543210fedcba9876543210\n",
    chip: "ARM implementer 0x41 part 0xd0c",
    osVersion: "Debian GNU/Linux 12",
  },
};
