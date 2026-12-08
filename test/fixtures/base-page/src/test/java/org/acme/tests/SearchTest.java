package org.acme.tests;
import static org.junit.Assert.*;
import org.acme.pages.SearchPage;
import org.junit.*;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.firefox.FirefoxDriver;
public class SearchTest {
    private WebDriver driver;
    private SearchPage search;
    @Before public void setUp() { driver = new FirefoxDriver(); search = new SearchPage(driver).open(); }
    @After public void tearDown() { driver.quit(); }
    @Test public void searchReturnsResults() {
        search.searchFor("anvil");
        assertEquals("Result count", "42 results", search.resultCount());
    }
    @Test public void openFirstResultShowsProductPage() {
        search.searchFor("anvil").openFirstResult();
        assertTrue("product page", driver.getCurrentUrl().contains("/product/"));
        assertEquals("Anvil 3000 | ACME", driver.getTitle());
    }
    @Test public void emptySearchShowsHint() {
        search.searchFor("");
        assertTrue(driver.getPageSource().contains("Please enter a search term"));
    }
}
