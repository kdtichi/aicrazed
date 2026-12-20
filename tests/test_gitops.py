import os
import tempfile
import unittest

from admin import gitops
from tests.helpers import git, make_repo

DATA_REL = "data/brands.json"


class GitTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.work, self.remote = make_repo(self.tmp.name)

    def edit_data(self, text='{"changed": true}\n'):
        with open(os.path.join(self.work, DATA_REL), "w", encoding="utf-8") as f:
            f.write(text)

    def edit_other(self):
        with open(os.path.join(self.work, "other.txt"), "a", encoding="utf-8") as f:
            f.write("more\n")


class StatusTest(GitTestCase):
    def test_clean_repo(self):
        status = gitops.status(self.work, DATA_REL)
        self.assertEqual(status["branch"], "main")
        self.assertFalse(status["dataChanged"])
        self.assertEqual(status["otherChanged"], [])
        self.assertEqual((status["ahead"], status["behind"]), (0, 0))

    def test_changed_data_and_other_files_are_reported_separately(self):
        self.edit_data()
        self.edit_other()
        status = gitops.status(self.work, DATA_REL)
        self.assertTrue(status["dataChanged"])
        self.assertEqual(status["otherChanged"], ["other.txt"])

    def test_behind_remote_is_detected(self):
        other = os.path.join(self.tmp.name, "other")
        git(self.tmp.name, "clone", self.remote, other)
        git(other, "config", "user.email", "x@example.com")
        git(other, "config", "user.name", "X")
        with open(os.path.join(other, "n.txt"), "w", encoding="utf-8") as f:
            f.write("n")
        git(other, "add", ".")
        git(other, "commit", "-m", "remote change")
        git(other, "push", "origin", "main")
        status = gitops.status(self.work, DATA_REL, fetch=True)
        self.assertEqual(status["behind"], 1)


class PublishTest(GitTestCase):
    def test_publishes_only_the_data_file(self):
        self.edit_data()
        self.edit_other()
        result = gitops.publish(self.work, DATA_REL, "Update Alpha")
        self.assertTrue(result["ok"])
        self.assertEqual(git(self.work, "log", "-1", "--format=%s"), "Update Alpha")
        self.assertEqual(git(self.work, "show", "--name-only", "--format=", "HEAD"), DATA_REL)
        self.assertEqual(git(self.remote, "log", "-1", "--format=%s", "main"), "Update Alpha")
        self.assertIn("other.txt", git(self.work, "status", "--short"))

    def test_nothing_to_publish(self):
        with self.assertRaises(gitops.GitError) as ctx:
            gitops.publish(self.work, DATA_REL, "Nothing")
        self.assertIn("nothing", str(ctx.exception).lower())

    def test_refuses_when_behind_remote(self):
        other = os.path.join(self.tmp.name, "other")
        git(self.tmp.name, "clone", self.remote, other)
        git(other, "config", "user.email", "x@example.com")
        git(other, "config", "user.name", "X")
        with open(os.path.join(other, "n.txt"), "w", encoding="utf-8") as f:
            f.write("n")
        git(other, "add", ".")
        git(other, "commit", "-m", "remote change")
        git(other, "push", "origin", "main")
        self.edit_data()
        with self.assertRaises(gitops.GitError) as ctx:
            gitops.publish(self.work, DATA_REL, "Update")
        self.assertIn("pull", str(ctx.exception).lower())
        self.assertEqual(git(self.work, "log", "-1", "--format=%s"), "initial")

    def test_refuses_on_another_branch(self):
        git(self.work, "checkout", "-b", "feature")
        self.edit_data()
        with self.assertRaises(gitops.GitError):
            gitops.publish(self.work, DATA_REL, "Update")

    def test_message_is_cleaned_and_required(self):
        self.edit_data()
        with self.assertRaises(gitops.GitError):
            gitops.publish(self.work, DATA_REL, "  \n\t ")
        gitops.publish(self.work, DATA_REL, "Line one\nline two\x00; rm -rf /")
        subject = git(self.work, "log", "-1", "--format=%s")
        self.assertNotIn("\n", subject)
        self.assertNotIn("\x00", subject)
        self.assertIn("rm -rf", subject)  # kept as plain text, never executed
        self.assertTrue(os.path.exists(os.path.join(self.work, "other.txt")))

    def test_message_is_length_limited(self):
        self.edit_data()
        gitops.publish(self.work, DATA_REL, "x" * 500)
        self.assertLessEqual(len(git(self.work, "log", "-1", "--format=%s")), gitops.MAX_MESSAGE)


class CleanMessageTest(unittest.TestCase):
    def test_clean_message(self):
        self.assertEqual(gitops.clean_message("  Hello\nworld  "), "Hello world")
        self.assertEqual(gitops.clean_message("\x00\x1f"), "")


if __name__ == "__main__":
    unittest.main()
