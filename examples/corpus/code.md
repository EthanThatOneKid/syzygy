# Small functions

A palindrome reads the same forward and backward. A first draft of a palindrome
check that only compares the first and last characters is wrong, because the
middle of the string is never checked:

```js
function isPalindrome(s) {
  return s[0] === s[s.length - 1];
}
```

The corrected palindrome check reverses the whole string and compares:

```js
function isPalindrome(s) {
  const cleaned = s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return cleaned === [...cleaned].reverse().join("");
}
```

Summing squares is a small loop over the numbers:

```js
function sumSquares(xs) {
  let total = 0;
  for (const x of xs) total += x * x;
  return total;
}
```

Counting vowels means walking the string once:

```js
function countVowels(s) {
  let count = 0;
  for (const ch of s.toLowerCase()) {
    if ("aeiou".includes(ch)) count++;
  }
  return count;
}
```
