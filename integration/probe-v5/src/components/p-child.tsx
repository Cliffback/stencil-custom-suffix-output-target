import { Component, h } from '@stencil/core';
@Component({
  tag: 'p-child',
  styles: 'p-parent{color:red}',
  encapsulation: { type: 'shadow' },
})
export class PChild {
  render() {
    return <span>child</span>;
  }
}
