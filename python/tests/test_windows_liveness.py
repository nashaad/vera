import ctypes
import unittest
from unittest.mock import MagicMock, patch

from vera.workflow import __main__ as workflow
from vera.workflow import _windows_process


class WindowsLivenessTests(unittest.TestCase):
    def test_waits_without_signalling_and_closes_handle(self):
        kernel = MagicMock()
        kernel.OpenProcess.return_value = 123
        with patch.object(ctypes, "WinDLL", return_value=kernel, create=True):
            kernel.WaitForSingleObject.return_value = 258
            self.assertTrue(_windows_process._alive(42))
            kernel.WaitForSingleObject.assert_called_with(123, 0)
            kernel.WaitForSingleObject.return_value = 0
            self.assertFalse(_windows_process._alive(42))
            kernel.CloseHandle.assert_called_with(123)
            kernel.WaitForSingleObject.return_value = 0xFFFFFFFF
            self.assertTrue(_windows_process._alive(42))

    def test_unknown_errors_are_conservatively_alive(self):
        kernel = MagicMock()
        kernel.OpenProcess.return_value = None
        with patch.object(ctypes, "WinDLL", return_value=kernel, create=True):
            with patch.object(ctypes, "get_last_error", return_value=87, create=True):
                self.assertFalse(_windows_process._alive(42))
            with patch.object(ctypes, "get_last_error", return_value=5, create=True):
                self.assertTrue(_windows_process._alive(42))
            with patch.object(ctypes, "get_last_error", return_value=99, create=True):
                self.assertTrue(_windows_process._alive(42))
        self.assertTrue(_windows_process._alive(0))

    def test_platform_branches_without_signalling(self):
        with patch.object(workflow.sys, "platform", "win32"):
            with patch.object(_windows_process, "_alive", return_value=True) as probe:
                with patch.object(workflow.os, "kill") as kill:
                    self.assertTrue(workflow._alive(42))
                    probe.assert_called_once_with(42)
                    kill.assert_not_called()
        for platform in ("darwin", "linux"):
            with patch.object(workflow.sys, "platform", platform):
                with patch.object(workflow.os, "kill") as kill:
                    self.assertTrue(workflow._alive(42))
                    kill.assert_called_once_with(42, 0)
