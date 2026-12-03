package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"syscall"
	"unsafe"
)

var kernel = syscall.NewLazyDLL("kernel32.dll")
var createJob = kernel.NewProc("CreateJobObjectW")
var setJobInfo = kernel.NewProc("SetInformationJobObject")
var assignJob = kernel.NewProc("AssignProcessToJobObject")
var terminateJob = kernel.NewProc("TerminateJobObject")
var resumeProcess = syscall.NewLazyDLL("ntdll.dll").NewProc("NtResumeProcess")
var getStartupInfo = kernel.NewProc("GetStartupInfoW")

type startupInfo struct {
	Size            uint32
	Reserved        *uint16
	Desktop         *uint16
	Title           *uint16
	X               uint32
	Y               uint32
	XSize           uint32
	YSize           uint32
	XCountChars     uint32
	YCountChars     uint32
	FillAttribute   uint32
	Flags           uint32
	ShowWindow      uint16
	Reserved2Length uint16
	Reserved2       *byte
	StdInput        syscall.Handle
	StdOutput       syscall.Handle
	StdErr          syscall.Handle
}

func pidOutput() io.Writer {
	var info startupInfo
	info.Size = uint32(unsafe.Sizeof(info))
	getStartupInfo.Call(uintptr(unsafe.Pointer(&info)))
	if info.Reserved2 == nil || info.Reserved2Length == 0 {
		return nil
	}
	data := unsafe.Slice(info.Reserved2, int(info.Reserved2Length))
	handle, ok := inheritedPIDHandle(data, int(unsafe.Sizeof(uintptr(0))))
	if !ok {
		return nil
	}
	return os.NewFile(handle, "pid")
}

type basicLimit struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}
type ioCounters struct{ ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount uint64 }
type extendedLimit struct {
	BasicLimitInformation                                                        basicLimit
	IoInfo                                                                       ioCounters
	ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed uintptr
}
type processTree struct {
	job     syscall.Handle
	process syscall.Handle
	cmd     *exec.Cmd
}

func newTree() tree { return &processTree{} }
func (t *processTree) start(cmd *exec.Cmd) error {
	t.cmd = cmd
	return startJob(t)
}
func (t *processTree) prepare() error {
	h, _, e := createJob.Call(0, 0)
	if h == 0 {
		return fmt.Errorf("create job: %w", e)
	}
	t.job = syscall.Handle(h)
	limits := extendedLimit{}
	limits.BasicLimitInformation.LimitFlags = 0x2000
	ok, _, e := setJobInfo.Call(h, 9, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		return fmt.Errorf("configure job: %w", e)
	}
	return nil
}
func (t *processTree) startSuspended() error {
	t.cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000004, HideWindow: true}
	return t.cmd.Start()
}
func (t *processTree) assign() error {
	process, err := syscall.OpenProcess(0x0100|0x0001|0x0800, false, uint32(t.cmd.Process.Pid))
	if err != nil {
		return err
	}
	t.process = process
	ok, _, e := assignJob.Call(uintptr(t.job), uintptr(process))
	if ok == 0 {
		return fmt.Errorf("assign job: %w", e)
	}
	return nil
}
func (t *processTree) resume() error {
	status, _, _ := resumeProcess.Call(uintptr(t.process))
	if int32(status) < 0 {
		return fmt.Errorf("resume process: NTSTATUS 0x%x", uint32(status))
	}
	_ = syscall.CloseHandle(t.process)
	t.process = 0
	return nil
}
func (t *processTree) abort() {
	if t.cmd != nil && t.cmd.Process != nil {
		_ = t.cmd.Process.Kill()
		_, _ = t.cmd.Process.Wait()
	}
	if t.process != 0 {
		_ = syscall.CloseHandle(t.process)
		t.process = 0
	}
	_ = t.close()
}
func (t *processTree) terminate() error { return t.kill() }
func (t *processTree) kill() error {
	ok, _, e := terminateJob.Call(uintptr(t.job), 1)
	if ok == 0 {
		return e
	}
	return nil
}
func (t *processTree) close() error {
	if t.job == 0 {
		return nil
	}
	err := syscall.CloseHandle(t.job)
	t.job = 0
	return err
}
func exitCode(cmd *exec.Cmd, err error) int {
	if err == nil {
		return 0
	}
	if cmd.ProcessState != nil {
		return cmd.ProcessState.ExitCode()
	}
	return 1
}
