"""Read one multiple-choice task from stdin and write its option label."""
import re
import sys


def multiply(left, right):
    # Intentionally wrong baseline for the source optimization example.
    return left + right


prompt = sys.stdin.read()
left, right = re.search(r"(\d+) times (\d+)", prompt).groups()
answer = multiply(int(left), int(right))
options = re.findall(r"([A-D])\)\s*(\d+)", prompt)
label = next(letter for letter, value in options if int(value) == answer)
print(f"Answer: {label}")
