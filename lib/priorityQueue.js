class PriorityQueue {
  constructor(compare) {
    this.compare = compare;
    this.heap = [];
  }

  size() {
    return this.heap.length;
  }

  isEmpty() {
    return this.heap.length === 0;
  }

  peek() {
    return this.heap[0] ?? null;
  }

  push(value) {
    this.heap.push(value);
    this.bubbleUp(this.heap.length - 1);
  }

  pop() {
    if (this.heap.length === 0) {
      return null;
    }

    const top = this.heap[0];
    const end = this.heap.pop();

    if (this.heap.length > 0) {
      this.heap[0] = end;
      this.bubbleDown(0);
    }

    return top;
  }

  bubbleUp(index) {
    let currentIndex = index;

    while (currentIndex > 0) {
      const parentIndex = Math.floor((currentIndex - 1) / 2);

      if (this.compare(this.heap[currentIndex], this.heap[parentIndex]) <= 0) {
        break;
      }

      this.swap(currentIndex, parentIndex);
      currentIndex = parentIndex;
    }
  }

  bubbleDown(index) {
    let currentIndex = index;
    const length = this.heap.length;

    while (true) {
      const left = currentIndex * 2 + 1;
      const right = currentIndex * 2 + 2;
      let nextIndex = currentIndex;

      if (left < length && this.compare(this.heap[left], this.heap[nextIndex]) > 0) {
        nextIndex = left;
      }

      if (right < length && this.compare(this.heap[right], this.heap[nextIndex]) > 0) {
        nextIndex = right;
      }

      if (nextIndex === currentIndex) {
        break;
      }

      this.swap(currentIndex, nextIndex);
      currentIndex = nextIndex;
    }
  }

  swap(first, second) {
    [this.heap[first], this.heap[second]] = [this.heap[second], this.heap[first]];
  }

  toSortedArray() {
    return [...this.heap].sort((left, right) => this.compare(right, left));
  }
}

module.exports = {
  PriorityQueue
};
